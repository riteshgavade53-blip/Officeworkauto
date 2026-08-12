const fields = ["ticket", "pos", "restaurant", "platform", "category", "attachment", "owner", "ai", "wait"];
const taskList = document.getElementById("taskList");
const status = document.getElementById("status");
const queueSummary = document.getElementById("queueSummary");
const workTime = document.getElementById("workTime");
const activeTaskTimer = document.getElementById("activeTaskTimer");
const timeLimitNotice = document.getElementById("timeLimitNotice");
const lockStatus = document.getElementById("lockStatus");
const changeLock = document.getElementById("changeLock");
let queue = [];
let extensionEnabled = true;
let editingIndex = null;
let activeTask = null;
let isRunning = false;
let interTaskWaitUntil = null;
const WORK_LIMIT_MINUTES = 8 * 60 + 30;

function currentDateKey() {
  return new Date().toLocaleDateString("en-CA");
}

function setStatus(running) {
  status.textContent = running ? "Running" : "Stopped";
  status.style.background = running ? "#198754" : "#dc3545";
}

function renderWorkTime(minutes = 0, limitReached = false) {
  const safeMinutes = Math.min(Math.max(0, Number(minutes) || 0), WORK_LIMIT_MINUTES);
  workTime.textContent = `Today's time: ${Math.floor(safeMinutes / 60)}h ${String(safeMinutes % 60).padStart(2, "0")}m / 8h 30m`;
  timeLimitNotice.hidden = !limitReached;
}

function renderActiveTaskTimer() {
  if (!isRunning) {
    activeTaskTimer.hidden = true;
    return;
  }
  if (!activeTask) {
    const remainingSeconds = Math.max(0, Math.ceil((Number(interTaskWaitUntil) - Date.now()) / 1000));
    if (!Number(interTaskWaitUntil) || !remainingSeconds) {
      activeTaskTimer.hidden = true;
      return;
    }
    const minutes = Math.floor(remainingSeconds / 60);
    const seconds = String(remainingSeconds % 60).padStart(2, "0");
    activeTaskTimer.textContent = `Next ticket starts in: ${minutes}m ${seconds}s`;
    activeTaskTimer.hidden = false;
    return;
  }
  const dueAt = Number(activeTask.dueAt);
  const remainingSeconds = dueAt ? Math.max(0, Math.ceil((dueAt - Date.now()) / 1000)) : Math.max(0, Number(activeTask.wait) || 0) * 60;
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = String(remainingSeconds % 60).padStart(2, "0");
  activeTaskTimer.textContent = `Running: ${activeTask.ticket} - ${minutes}m ${seconds}s remaining`;
  activeTaskTimer.hidden = false;
}

function renderLockStatus(title, running) {
  lockStatus.textContent = title ? `Locked tab: ${title}` : "Locked tab: None";
  changeLock.disabled = Boolean(running);
}

function saveQueue() {
  chrome.storage.local.set({ queue, queueDate: currentDateKey() });
}

function renderQueue() {
  taskList.innerHTML = "";
  const pendingCount = queue.filter((task) => task.status === "pending").length;
  const completedCount = queue.filter((task) => task.status === "completed").length;
  queueSummary.textContent = `${pendingCount} Pending / ${completedCount} Done`;
  queueSummary.textContent = `${pendingCount} Pending · ${queue.length - pendingCount} Done`;
  if (!queue.length) {
    taskList.innerHTML = "<div class='empty'>No Tasks Added</div>";
    return;
  }
  queue.forEach((task, index) => {
    const taskStatus = ["pending", "running", "completed", "failed", "internet_failed", "tab_closed", "chrome_stopped"].includes(task.status) ? task.status : "pending";
    const row = document.createElement("div");
    row.className = `task ${taskStatus}`;
    const label = taskStatus === "completed" ? "Done" : taskStatus === "running" ? "Working" : taskStatus === "internet_failed" ? "Internet loss fail" : taskStatus === "tab_closed" ? "Tab close fail" : taskStatus === "failed" ? "Failed" : taskStatus === "chrome_stopped" ? "Chrome stopped" : "Pending";
    row.innerHTML = `<input class="taskCheck" type="checkbox" aria-label="Task completed"><div class="taskInfo"><span class="ticket"></span><span class="wait"></span><label class="gapAfterLabel">Next ticket gap <input class="gapAfter" type="number" min="0" max="120" step="1" aria-label="Next ticket gap in minutes"> min</label></div><span class="taskState ${taskStatus}"></span><button class="editBtn" aria-label="Edit task">Edit</button><button class="deleteBtn" aria-label="Delete task">Delete</button>`;
    const checkbox = row.querySelector(".taskCheck");
    checkbox.checked = taskStatus === "completed";
    checkbox.disabled = true;
    row.querySelector(".ticket").textContent = task.ticket;
    row.querySelector(".wait").textContent = `${task.restaurant || "Restaurant not added"} · ${task.platform || "Platform not added"} · ${task.wait} min`;
    const gapAfter = row.querySelector(".gapAfter");
    gapAfter.value = Math.max(0, Number(task.gapAfter) || 0);
    gapAfter.addEventListener("change", () => {
      const minutes = Math.min(120, Math.max(0, Number(gapAfter.value) || 0));
      gapAfter.value = minutes;
      chrome.storage.local.get(["queue"], ({ queue: latestQueue = [] }) => {
        if (latestQueue.some((item) => item.ticket === task.ticket)) {
          chrome.storage.local.set({ queue: latestQueue.map((item) => item.ticket === task.ticket ? { ...item, gapAfter: minutes } : item), queueDate: currentDateKey() });
        }
      });
    });
    row.querySelector(".taskState").textContent = label;
    const retryable = ["failed", "internet_failed", "tab_closed", "chrome_stopped"].includes(taskStatus);
    if (retryable && task.failureReason) {
      row.querySelector(".taskState").title = task.failureReason;
      row.querySelector(".wait").textContent = task.failureReason;
    }
    if (retryable) {
      const state = row.querySelector(".taskState");
      state.title = `${task.failureReason || "Task failed"} Click to move this task back to Pending.`;
      state.setAttribute("role", "button");
      state.tabIndex = 0;
      state.addEventListener("click", () => {
        chrome.storage.local.get(["queue"], ({ queue: latestQueue = [] }) => {
          const savedTask = latestQueue.find((item) => item.ticket === task.ticket);
          if (!savedTask) return;
          savedTask.status = "pending";
          savedTask.failureReason = "";
          savedTask.startedAt = null;
          savedTask.dueAt = null;
          chrome.storage.local.set({ queue: latestQueue, queueDate: currentDateKey() });
        });
      });
      state.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          state.click();
        }
      });
    }
    row.querySelector(".editBtn").addEventListener("click", () => {
      fields.forEach((id) => { document.getElementById(id).value = task[id] ?? ""; });
      editingIndex = index;
      document.getElementById("addTask").textContent = "Update Task";
      document.getElementById("ticket").focus();
    });
    row.querySelector(".deleteBtn").addEventListener("click", () => {
      if (editingIndex === index) {
        editingIndex = null;
        document.getElementById("addTask").textContent = "Add Task";
      } else if (editingIndex !== null && index < editingIndex) {
        editingIndex -= 1;
      }
      // Let the background reconcile an active/running task before rendering.
      // This prevents a deleted old task from being submitted after bulk edits.
      chrome.storage.local.get(["queue"], ({ queue: latestQueue = [] }) => {
        chrome.storage.local.set({ queue: latestQueue.filter((item) => item.ticket !== task.ticket), queueDate: currentDateKey() });
      });
    });
    taskList.appendChild(row);
  });
  queueSummary.textContent = `${pendingCount} Pending / ${completedCount} Done`;
}

function renderExtensionToggle() {
  const button = document.getElementById("extensionToggle");
  button.textContent = `Extension: ${extensionEnabled ? "ON" : "OFF"}`;
  button.className = `toggle ${extensionEnabled ? "on" : "off"}`;
}

function loadQueue() {
  chrome.storage.local.get(["queue", "queueDate", "running", "activeTask", "interTaskWaitUntil", "extensionEnabled", "workMinutes", "workDate", "timeLimitReached", "lockedTabTitle"], (data) => {
    if (data.queueDate && data.queueDate !== currentDateKey()) {
      queue = [];
      chrome.storage.local.set({ queue, queueDate: currentDateKey(), running: false, workMinutes: 0, workDate: currentDateKey(), timeLimitReached: false });
      renderQueue();
      renderExtensionToggle();
      setStatus(false);
      renderWorkTime();
      return;
    }
    queue = data.queue || [];
    extensionEnabled = data.extensionEnabled !== false;
    activeTask = data.activeTask || null;
    interTaskWaitUntil = data.interTaskWaitUntil || null;
    isRunning = extensionEnabled && Boolean(data.running);
    renderQueue();
    renderExtensionToggle();
    setStatus(isRunning);
    renderWorkTime(data.workDate === currentDateKey() ? data.workMinutes : 0, Boolean(data.timeLimitReached));
    renderActiveTaskTimer();
    renderLockStatus(data.lockedTabTitle, isRunning);
  });
}

document.getElementById("addTask").addEventListener("click", () => {
  const task = Object.fromEntries(fields.map((id) => [id, document.getElementById(id).value.trim()]));
  task.wait = Number(task.wait) || 10;
  if (!task.ticket) return alert("Enter Ticket ID");
  if (editingIndex === null && queue.some((item) => item.ticket === task.ticket)) return alert("Ticket already exists");
  if (editingIndex !== null) {
    if (queue.some((item, index) => index !== editingIndex && item.ticket === task.ticket)) return alert("Ticket already exists");
    task.status = queue[editingIndex].status === "completed" ? "completed" : "pending";
    task.gapAfter = queue[editingIndex].gapAfter || 0;
    queue[editingIndex] = task;
    editingIndex = null;
    document.getElementById("addTask").textContent = "Add Task";
  } else {
    task.status = "pending";
    task.gapAfter = 0;
    queue.push(task);
  }
  saveQueue();
  renderQueue();
  fields.filter((id) => id !== "wait").forEach((id) => { document.getElementById(id).value = id === "ai" ? "No" : ""; });
  document.getElementById("ticket").focus();
});

document.getElementById("start").addEventListener("click", () => {
  if (!extensionEnabled) return alert("Pehle Extension ON karein");
  chrome.storage.local.get(["queue", "workMinutes", "workDate", "timeLimitReached"], (data) => {
    const pending = (data.queue || []).some((task) => task.status === "pending");
    if (!pending) return alert("Start karne ke liye ek Pending task add karein.");
    const usedMinutes = data.workDate === currentDateKey() ? Number(data.workMinutes) || 0 : 0;
    if (data.timeLimitReached || usedMinutes >= WORK_LIMIT_MINUTES) {
      return alert("Aaj ka 8h 30m extension limit complete ho chuka hai. Kal queue automatically reset hogi.");
    }
    chrome.runtime.sendMessage({ action: "START" });
  });
});

document.getElementById("extensionToggle").addEventListener("click", () => {
  extensionEnabled = !extensionEnabled;
  chrome.storage.local.set({ extensionEnabled, running: extensionEnabled ? false : false });
  renderExtensionToggle();
  setStatus(false);
});

function splitRow(row) {
  const delimiter = row.includes("\t") ? "\t" : ",";
  return row.split(delimiter).map((value) => value.trim().replace(/^"|"$/g, ""));
}

document.getElementById("importTasks").addEventListener("click", () => {
  const lines = document.getElementById("bulkTasks").value.trim().split(/\r?\n/).filter(Boolean);
  if (!lines.length) return alert("Pehle tasks paste karein");
  let added = 0;
  lines.forEach((line) => {
    const values = splitRow(line);
    if (!values[0] || queue.some((item) => item.ticket === values[0])) return;
    const task = Object.fromEntries(fields.map((field, index) => [field, values[index] || ""]));
    task.wait = Number(task.wait) || 10;
    task.ai = task.ai || "No";
    task.status = "pending";
    task.gapAfter = 0;
    queue.push(task);
    added += 1;
  });
  saveQueue();
  renderQueue();
  document.getElementById("bulkTasks").value = "";
  alert(`${added} task import hue`);
});
document.getElementById("pause").addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "PAUSE" });
  setStatus(false);
});
changeLock.addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "CHANGE_LOCK" });
});
document.getElementById("clear").addEventListener("click", () => {
  if (!confirm("Delete all tasks?")) return;
  queue = [];
  saveQueue();
  renderQueue();
});

document.getElementById("resetLimit").addEventListener("click", () => {
  if (!confirm("Reset today's extension time limit? Your task queue will stay saved.")) return;
  chrome.storage.local.set({
    workMinutes: 0,
    workDate: currentDateKey(),
    timeLimitReached: false,
    running: false
  }, () => {
    renderWorkTime(0, false);
    setStatus(false);
  });
});

chrome.storage.onChanged.addListener(loadQueue);
chrome.runtime.onMessage.addListener((message) => {
  if (message.action === "START_REJECTED" || message.action === "LOCK_REJECTED") alert(message.reason);
});
setInterval(renderActiveTaskTimer, 1000);
loadQueue();
