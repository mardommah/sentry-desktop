import { invoke, isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";

const invokeCommand = (...args) => {
  if (!isTauri()) throw new Error("The Sentry API is available only in the desktop window. Run `npm run dev`; do not open the Vite URL in a browser.");
  return invoke(...args);
};

const elements = {
  tokenForm: document.querySelector("#token-form"),
  token: document.querySelector("#token"),
  settings: document.querySelector("#settings-button"),
  organization: document.querySelector("#organization"),
  project: document.querySelector("#project"),
  refresh: document.querySelector("#refresh"),
  status: document.querySelector("#status"),
  issues: document.querySelector("#issues"),
  count: document.querySelector("#issue-count"),
  detail: document.querySelector("#detail"),
};

const formatDate = (value) => value ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—";
const setStatus = (message, error = false) => {
  elements.status.textContent = message;
  elements.status.classList.toggle("error", error);
};

function issueButton(issue) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "issue";
  button.innerHTML = `
    <span class="issue-main"><strong></strong><small></small></span>
    <span class="issue-meta"><span></span><small></small></span>`;
  button.querySelector("strong").textContent = issue.title;
  button.querySelector(".issue-main small").textContent = issue.culprit || "Location unavailable";
  button.querySelector(".issue-meta span").textContent = `${issue.count} events`;
  button.querySelector(".issue-meta small").textContent = formatDate(issue.lastSeen);
  button.addEventListener("click", () => loadDetail(issue.id, button));
  return button;
}

async function loadOrganizations() {
  setStatus("Loading organizations…");
  try {
    const organizations = await invokeCommand("list_organizations");
    elements.organization.replaceChildren();
    for (const organization of organizations) {
      const option = document.createElement("option");
      option.value = organization.slug;
      option.textContent = organization.name;
      elements.organization.append(option);
    }
    elements.organization.disabled = organizations.length === 0;
    elements.refresh.disabled = organizations.length === 0;
    if (organizations.length === 0) setStatus("This token has no accessible organizations.", true);
    else await loadProjects();
  } catch (error) {
    setStatus(String(error), true);
    elements.tokenForm.hidden = false;
  }
}

async function loadProjects() {
  const organization = elements.organization.value;
  if (!organization) return;
  setStatus("Loading projects…");
  elements.project.disabled = true;
  try {
    const projects = await invokeCommand("list_projects", { organization });
    elements.project.replaceChildren(new Option("All projects", ""));
    for (const project of projects) elements.project.add(new Option(project.name, project.slug));
    elements.project.disabled = false;
    await loadIssues();
  } catch (error) {
    setStatus(String(error), true);
  }
}

async function loadIssues() {
  const organization = elements.organization.value;
  if (!organization) return;
  setStatus("Loading issues…");
  elements.issues.replaceChildren();
  try {
    const issues = await invokeCommand("list_issues", { organization, project: elements.project.value || null });
    elements.count.textContent = String(issues.length);
    for (const issue of issues) elements.issues.append(issueButton(issue));
    setStatus(issues.length ? `Showing ${issues.length} latest issues.` : "No unresolved issues found.");
  } catch (error) {
    setStatus(String(error), true);
  }
}

const addTextElement = (parent, tag, text, className) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  parent.append(element);
  return element;
};

function renderLatestEvent(event, parent) {
  const section = document.createElement("section");
  section.className = "event-detail";
  addTextElement(section, "h3", "Latest event");
  if (event.message) addTextElement(section, "p", event.message, "event-message");

  const eventMeta = document.createElement("div");
  eventMeta.className = "event-meta";
  for (const [label, value] of [
    ["Event ID", event.eventID],
    ["Platform", event.platform],
    ["Received", formatDate(event.dateCreated)],
  ]) {
    if (!value) continue;
    const item = document.createElement("div");
    addTextElement(item, "small", label);
    addTextElement(item, "span", String(value));
    eventMeta.append(item);
  }
  section.append(eventMeta);

  const entries = Array.isArray(event.entries) ? event.entries : [];
  const exceptionValues = entries.find((entry) => entry.type === "exception")?.data?.values || [];
  if (exceptionValues.length) {
    addTextElement(section, "h3", "Exceptions");
    for (const exception of exceptionValues) {
      const block = document.createElement("div");
      block.className = "exception";
      addTextElement(block, "h4", [exception.type, exception.value].filter(Boolean).join(": ") || "Exception");
      const frames = exception.stacktrace?.frames || [];
      for (const frame of frames) {
        const row = document.createElement("div");
        row.className = `frame${frame.inApp ? " in-app" : ""}`;
        addTextElement(row, "code", frame.function || "<unknown>");
        addTextElement(row, "small", `${frame.filename || frame.module || "unknown"}${frame.lineNo ? `:${frame.lineNo}` : ""}`);
        if (frame.contextLine) addTextElement(row, "pre", frame.contextLine);
        block.append(row);
      }
      section.append(block);
    }
  }

  if (Array.isArray(event.tags) && event.tags.length) {
    addTextElement(section, "h3", "Tags");
    const tags = document.createElement("div");
    tags.className = "tags";
    for (const tag of event.tags) addTextElement(tags, "span", `${tag.key}: ${tag.value}`);
    section.append(tags);
  }

  const breadcrumbs = entries.find((entry) => entry.type === "breadcrumbs")?.data?.values || [];
  if (breadcrumbs.length) {
    const details = document.createElement("details");
    addTextElement(details, "summary", `Breadcrumbs (${breadcrumbs.length})`);
    const list = document.createElement("div");
    list.className = "breadcrumbs";
    for (const crumb of breadcrumbs) {
      addTextElement(list, "div", `${formatDate(crumb.timestamp)}  ${crumb.category || crumb.type || "event"}  ${crumb.message || ""}`);
    }
    details.append(list);
    section.append(details);
  }

  const raw = document.createElement("details");
  addTextElement(raw, "summary", "All event data");
  addTextElement(raw, "pre", JSON.stringify(event, null, 2), "raw-event");
  section.append(raw);
  parent.append(section);
}

async function loadDetail(issueId, selectedButton) {
  document.querySelectorAll(".issue.selected").forEach((node) => node.classList.remove("selected"));
  selectedButton.classList.add("selected");
  elements.detail.className = "detail loading";
  elements.detail.textContent = "Loading details…";
  try {
    const issue = await invokeCommand("get_issue_detail", { issueId });
    elements.detail.className = "detail";
    elements.detail.innerHTML = `
      <span class="level"></span><h2></h2><p class="culprit"></p>
      <dl>
        <div><dt>Status</dt><dd class="status-value"></dd></div>
        <div><dt>Events</dt><dd class="count-value"></dd></div>
        <div><dt>Users</dt><dd class="users-value"></dd></div>
        <div><dt>First seen</dt><dd class="first-value"></dd></div>
        <div><dt>Last seen</dt><dd class="last-value"></dd></div>
      </dl>
      <a target="_blank" rel="noreferrer">Open in Sentry</a>`;
    elements.detail.querySelector(".level").textContent = issue.level;
    elements.detail.querySelector("h2").textContent = issue.title;
    elements.detail.querySelector(".culprit").textContent = issue.culprit || "Location unavailable";
    elements.detail.querySelector(".status-value").textContent = issue.status;
    elements.detail.querySelector(".count-value").textContent = issue.count;
    elements.detail.querySelector(".users-value").textContent = issue.userCount;
    elements.detail.querySelector(".first-value").textContent = formatDate(issue.firstSeen);
    elements.detail.querySelector(".last-value").textContent = formatDate(issue.lastSeen);
    const link = elements.detail.querySelector("a");
    link.href = issue.permalink;
    link.addEventListener("click", async (event) => {
      event.preventDefault();
      try {
        await openUrl(issue.permalink);
      } catch (error) {
        setStatus(`Failed to open Sentry: ${String(error)}`, true);
      }
    });
    renderLatestEvent(issue.latestEvent || {}, elements.detail);
  } catch (error) {
    elements.detail.className = "detail empty";
    elements.detail.textContent = String(error);
  }
}

elements.settings.addEventListener("click", () => { elements.tokenForm.hidden = !elements.tokenForm.hidden; });
elements.tokenForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setStatus("Validating token…");
  try {
    await invokeCommand("set_auth_token", { token: elements.token.value });
    elements.token.value = "";
    elements.tokenForm.hidden = true;
    await loadOrganizations();
  } catch (error) {
    setStatus(String(error), true);
  }
});
elements.organization.addEventListener("change", loadProjects);
elements.project.addEventListener("change", loadIssues);
elements.refresh.addEventListener("click", loadIssues);

loadOrganizations();
