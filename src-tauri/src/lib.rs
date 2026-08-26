use std::sync::RwLock;

use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_store::StoreExt;
use thiserror::Error;

const API_BASE: &str = "https://sentry.io/api/0";
const STORE_FILE: &str = "settings.json";
const TOKEN_KEY: &str = "sentry_token";

struct AppState {
    client: Client,
    token: RwLock<Option<String>>,
}

#[derive(Debug, Error)]
enum ApiError {
    #[error("Sentry API token is not configured.")]
    MissingToken,
    #[error("Sentry rejected the token. Check its value and scopes.")]
    Unauthorized,
    #[error("Sentry resource not found or the token has no access.")]
    NotFound,
    #[error("Sentry API request failed ({0}).")]
    Http(StatusCode),
    #[error("Could not connect to Sentry: {0}")]
    Request(#[from] reqwest::Error),
    #[error("Token state is unavailable.")]
    State,
    #[error("Could not save application settings: {0}")]
    Storage(String),
}

impl serde::Serialize for ApiError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Deserialize, Serialize)]
struct Organization {
    slug: String,
    name: String,
}

#[derive(Deserialize, Serialize)]
struct Project {
    slug: String,
    name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct IssueSummary {
    id: String,
    title: String,
    culprit: String,
    level: String,
    status: String,
    count: String,
    last_seen: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct IssueDetail {
    id: String,
    title: String,
    culprit: String,
    level: String,
    status: String,
    count: String,
    user_count: u64,
    first_seen: String,
    last_seen: String,
    permalink: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IssueDetailResponse {
    #[serde(flatten)]
    issue: IssueDetail,
    latest_event: serde_json::Value,
}

impl AppState {
    fn auth_token(&self) -> Result<String, ApiError> {
        self.token
            .read()
            .map_err(|_| ApiError::State)?
            .clone()
            .ok_or(ApiError::MissingToken)
    }

    async fn get<T: serde::de::DeserializeOwned>(&self, path: &str) -> Result<T, ApiError> {
        self.get_with_token(path, &self.auth_token()?).await
    }

    async fn get_with_token<T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        token: &str,
    ) -> Result<T, ApiError> {
        let response = self
            .client
            .get(format!("{API_BASE}{path}"))
            .bearer_auth(token)
            .send()
            .await?;
        match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => Err(ApiError::Unauthorized),
            StatusCode::NOT_FOUND => Err(ApiError::NotFound),
            status if !status.is_success() => Err(ApiError::Http(status)),
            _ => Ok(response.json().await?),
        }
    }
}

#[tauri::command]
async fn set_auth_token(
    token: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), ApiError> {
    let token = token.trim();
    if token.is_empty() {
        return Err(ApiError::MissingToken);
    }
    state
        .get_with_token::<Vec<Organization>>("/organizations/", token)
        .await?;
    let store = app
        .store(STORE_FILE)
        .map_err(|error| ApiError::Storage(error.to_string()))?;
    store.set(TOKEN_KEY, serde_json::Value::String(token.to_owned()));
    store
        .save()
        .map_err(|error| ApiError::Storage(error.to_string()))?;
    *state.token.write().map_err(|_| ApiError::State)? = Some(token.to_owned());
    Ok(())
}

#[tauri::command]
async fn list_organizations(state: State<'_, AppState>) -> Result<Vec<Organization>, ApiError> {
    state.get("/organizations/").await
}

fn valid_slug(value: &str) -> bool {
    !value.is_empty()
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[tauri::command]
async fn list_projects(
    organization: String,
    state: State<'_, AppState>,
) -> Result<Vec<Project>, ApiError> {
    if !valid_slug(&organization) {
        return Err(ApiError::NotFound);
    }
    state
        .get(&format!("/organizations/{organization}/projects/"))
        .await
}

#[tauri::command]
async fn list_issues(
    organization: String,
    project: Option<String>,
    state: State<'_, AppState>,
) -> Result<Vec<IssueSummary>, ApiError> {
    if !valid_slug(&organization) || project.as_deref().is_some_and(|value| !valid_slug(value)) {
        return Err(ApiError::NotFound);
    }
    let path = match project {
        Some(project) => {
            format!("/projects/{organization}/{project}/issues/?query=is:unresolved&limit=50")
        }
        None => format!("/organizations/{organization}/issues/?query=is:unresolved&limit=50"),
    };
    state.get(&path).await
}

#[tauri::command]
async fn get_issue_detail(
    issue_id: String,
    state: State<'_, AppState>,
) -> Result<IssueDetailResponse, ApiError> {
    if issue_id.is_empty() || !issue_id.chars().all(|c| c.is_ascii_digit()) {
        return Err(ApiError::NotFound);
    }
    let issue = state.get(&format!("/issues/{issue_id}/")).await?;
    let latest_event = state
        .get(&format!("/issues/{issue_id}/events/latest/"))
        .await?;
    Ok(IssueDetailResponse {
        issue,
        latest_event,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let environment_token = std::env::var("SENTRY_AUTH_TOKEN")
        .ok()
        .filter(|value| !value.trim().is_empty());
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .setup(move |app| {
            let store = app.store(STORE_FILE)?;
            let stored_token = store
                .get(TOKEN_KEY)
                .and_then(|value| value.as_str().map(str::to_owned))
                .filter(|value| !value.trim().is_empty());
            app.manage(AppState {
                client: Client::new(),
                token: RwLock::new(environment_token.clone().or(stored_token)),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_auth_token,
            list_organizations,
            list_projects,
            list_issues,
            get_issue_detail
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tauri application");
}
