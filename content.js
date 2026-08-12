console.log("Catalogue Auto loaded");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let activeTicket = null;
let fillingTicket = null;
let launchingTicket = null;

function showLockBadge() {
  if (document.getElementById("catalogue-auto-lock-badge")) return;
  const badge = document.createElement("div");
  badge.id = "catalogue-auto-lock-badge";
  badge.title = "Catalogue Auto: This tab is locked";
  badge.setAttribute("aria-label", "Catalogue Auto: This tab is locked");
  Object.assign(badge.style, {
    position: "fixed", top: "12px", right: "12px", zIndex: "2147483647",
    width: "16px", height: "16px", background: "#22a559", border: "2px solid #fff",
    borderRadius: "3px", boxShadow: "0 1px 4px rgba(0,0,0,.28)", pointerEvents: "none"
  });
  document.documentElement.appendChild(badge);
}

function clearLockBadge() {
  document.getElementById("catalogue-auto-lock-badge")?.remove();
}

async function isLockedTab() {
  try {
    const response = await chrome.runtime.sendMessage({ action: "IS_TAB_LOCKED" });
    return Boolean(response?.locked);
  } catch {
    return false;
  }
}

function normalise(value) {
  return String(value || "").replace(/\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function setValue(element, value) {
  if (!element || value === undefined || value === null || value === "") return false;
  // React tracks the native value setter. Calling only element.value can update
  // what is visible without updating React's controlled-component state.
  const ownSetter = Object.getOwnPropertyDescriptor(element, "value")?.set;
  const prototype = Object.getPrototypeOf(element);
  const prototypeSetter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  if (prototypeSetter && ownSetter !== prototypeSetter) prototypeSetter.call(element, String(value));
  else if (ownSetter) ownSetter.call(element, String(value));
  else element.value = String(value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  element.dispatchEvent(new Event("blur", { bubbles: true }));
  return true;
}

function frameworkClick(element) {
  element.focus();
  // Some component libraries listen to the complete pointer/mouse sequence,
  // rather than a programmatic HTMLElement.click() alone.
  if (typeof PointerEvent === "function") {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "mouse", isPrimary: true }));
    element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerType: "mouse", isPrimary: true }));
  }
  element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
  element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, view: window }));
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
}

function findLabel(labelText) {
  const wanted = normalise(labelText);
  return [...document.querySelectorAll("label")].find((label) => {
    const actual = normalise(label.textContent);
    return actual === wanted || actual.includes(wanted) || wanted.includes(actual);
  });
}

function inputForLabel(labelText) {
  const label = findLabel(labelText);
  if (label) {
    const id = label.getAttribute("for");
    const linked = id && document.getElementById(id);
    if (linked) return linked;
    const root = label.closest(".form-item, .space-y-2, div") || label.parentElement;
    const nearby = root?.querySelector("input, textarea");
    if (nearby) return nearby;
  }
  const wanted = normalise(labelText);
  return [...document.querySelectorAll("input, textarea")].find((input) =>
    normalise(input.placeholder).includes(wanted) || normalise(input.name).includes(wanted)
  ) || null;
}

async function selectForLabel(labelText, value) {
  if (!value) return true;
  const label = findLabel(labelText);
  const root = label?.closest(".form-item, .space-y-2, div") || label?.parentElement;
  const nativeSelect = root?.querySelector("select");
  if (nativeSelect) {
    const option = [...nativeSelect.options].find((item) => normalise(item.value) === normalise(value) || normalise(item.textContent) === normalise(value));
    if (!option) return false;
    nativeSelect.value = option.value;
    nativeSelect.dispatchEvent(new Event("input", { bubbles: true }));
    nativeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  const trigger = root?.querySelector('[role="combobox"], button[role="combobox"]');
  if (!trigger) return false;
  trigger.click();
  await sleep(200);
  const choice = [...document.querySelectorAll('[role="option"], [role="menuitem"], [data-radix-collection-item], li')]
    .find((item) => normalise(item.textContent) === normalise(value));
  if (!choice) return false;
  choice.click();
  return true;
}

function buttonWithText(text) {
  const wanted = normalise(text);
  return [...document.querySelectorAll("button")].find((button) =>
    !button.disabled && normalise(button.textContent).includes(wanted)
  );
}

function startTimerButton() {
  return buttonWithText("Start Timer") || buttonWithText("Start Task");
}

function dashboardTicketInput() {
  return document.querySelector('input[placeholder*="TCK-12345"]')
    || [...document.querySelectorAll("input")].find((input) => normalise(input.placeholder).includes("ticket"));
}

async function beginTask(task) {
  const input = dashboardTicketInput();
  // The current dashboard uses "New Task". Older variants use "Start Task".
  const start = buttonWithText("New Task") || buttonWithText("Start Task");
  if (!start) return false;
  if (launchingTicket === task.ticket) return true;
  launchingTicket = task.ticket;
  // New Task dashboards do not have a ticket field; ticket is entered on /form/menu.
  if (input) setValue(input, task.ticket);
  // Allow React to commit the new state before its Start Task handler runs.
  await sleep(350);
  frameworkClick(start);
  return true;
}

function submitButton() {
  // Prefer the current website action exactly. Keep the generic fallback for
  // older versions of the form. The popup checkbox is never clicked.
  return [...document.querySelectorAll("button")].find((button) =>
    !button.disabled && normalise(button.textContent) === "submit & stop timer"
  ) || buttonWithText("Submit");
}

async function waitForSubmitButton(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let button = submitButton();
  while (!button && Date.now() < deadline) {
    await sleep(250);
    button = submitButton();
  }
  return button;
}

async function fillForm(task) {
  if (fillingTicket === task.ticket) return;
  fillingTicket = task.ticket;
  try {
    const ticket = inputForLabel("Ticket ID");
    if (!ticket) return;

    // On the current site Ticket ID becomes disabled after the timer starts.
    // Never try to overwrite that protected value. If this is the pre-timer
    // form, set the queued ticket and start the timer before filling details.
    if (!ticket.disabled) {
      const start = startTimerButton();
      if (start) {
        setValue(ticket, task.ticket);
        await sleep(350);
        frameworkClick(start);
        return;
      }
    }
    const pos = inputForLabel("POS ID");
    // The detail fields appear only after the site's timer has started.
    if (!pos) return;
    setValue(pos, task.pos);
    setValue(inputForLabel("Restaurant Name"), task.restaurant);
    if (!(await selectForLabel("Platform", task.platform))) throw new Error("Platform field/value not found");
    if (!(await selectForLabel("Category", task.category))) throw new Error("Category field/value not found");
    if (!(await selectForLabel("Attachment Type", task.attachment))) throw new Error("Attachment Type field/value not found");
    setValue(inputForLabel("Owner Contact Number") || inputForLabel("Owner Number"), task.owner);
    if (!(await selectForLabel("AI Used", task.ai))) throw new Error("AI Used field/value not found");

    const waitMinutes = Math.max(1, Number(task.wait) || 10);
    // Store an absolute deadline in the queue. If Chrome is closed and opened
    // again, the website task keeps running and the extension waits only for
    // the time that is actually left.
    const dueAt = Number(task.dueAt) || (Date.now() + waitMinutes * 60 * 1000);
    await sleep(Math.max(0, dueAt - Date.now()));
    const { running, extensionEnabled, activeTask } = await chrome.storage.local.get(["running", "extensionEnabled", "activeTask"]);
    if (!running || extensionEnabled === false || activeTask?.ticket !== task.ticket) return;
    const button = await waitForSubmitButton();
    if (!button) throw new Error("Submit & Stop Timer button was not found after 30 seconds");
    // This is a React/Shadcn button. Send the complete user-like event sequence
    // so its Submit & Stop Timer handler is consistently invoked.
    frameworkClick(button);
    await sleep(1500);
    await chrome.storage.local.remove("activeTask");
    chrome.runtime.sendMessage({ action: "COMPLETE", ticket: task.ticket });
  } catch (error) {
    console.error("Catalogue Auto failed:", error);
    await chrome.storage.local.remove("activeTask");
    chrome.runtime.sendMessage({ action: "FAILED", ticket: task.ticket, reason: error.message });
  } finally {
    fillingTicket = null;
  }
}

async function continueTask(task) {
  if (!task || fillingTicket === task.ticket) return;
  activeTicket = task.ticket;
  if (await beginTask(task)) return;
  await fillForm(task);
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.action === "SHOW_LOCK_BADGE") return showLockBadge();
  if (message.action === "CLEAR_LOCK_BADGE") return clearLockBadge();
  if (message.action !== "FILL_FORM") return;
  showLockBadge();
  chrome.storage.local.set({ activeTask: message.task }, () => continueTask(message.task));
});

// A person stopping the task on the website must also stop the queue. Capture
// only real user clicks so extension-generated clicks never pause automation.
document.addEventListener("click", (event) => {
  if (!event.isTrusted) return;
  const button = event.target.closest("button, [role='button']");
  const text = normalise(button?.textContent);
  if (!button || !text.includes("stop")) return;
  chrome.storage.local.get(["activeTask"], ({ activeTask }) => {
    if (!activeTask) return;
    const action = text.includes("submit") ? "SITE_SUBMIT_AND_STOP" : "SITE_STOPPED";
    chrome.runtime.sendMessage({ action, ticket: activeTask.ticket });
  });
}, true);

// The app is a single-page React app. Watch route/DOM changes so filling resumes
// after Start Task moves from /dashboard to /form/menu without a page reload.
let checkQueued = false;
function checkActiveTask() {
  if (checkQueued) return;
  checkQueued = true;
  setTimeout(async () => {
    checkQueued = false;
    const { activeTask, running, extensionEnabled } = await chrome.storage.local.get(["activeTask", "running", "extensionEnabled"]);
    if (activeTask && running && extensionEnabled !== false && await isLockedTab()) continueTask(activeTask);
  }, 100);
}

new MutationObserver(checkActiveTask).observe(document.documentElement, { childList: true, subtree: true });
window.addEventListener("popstate", checkActiveTask);
checkActiveTask();
isLockedTab().then((locked) => {
  if (locked) showLockBadge();
});
window.addEventListener("offline", () => chrome.runtime.sendMessage({ action: "OFFLINE" }));
