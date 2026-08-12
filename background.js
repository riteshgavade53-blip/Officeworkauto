function updateTaskStatus(ticket, status, failureReason = "") {
  return new Promise((resolve) => chrome.storage.local.get(["queue"], ({ queue = [] }) => {
    const task = queue.find((item) => item.ticket === ticket);
    if (task) {
      task.status = status;
      task.failureReason = ["failed", "internet_failed", "tab_closed", "chrome_stopped"].includes(status) ? failureReason : "";
    }
    chrome.storage.local.set({ queue }, resolve);
  }));
}

const DAILY_RESET_ALARM = "dailyQueueReset";
const NEXT_TASK_ALARM = "nextTaskStart";
const WORK_LIMIT_MINUTES = 8 * 60 + 30;

function currentDateKey() {
  return new Date().toLocaleDateString("en-CA");
}

function nextMidnight() {
  const tomorrow = new Date();
  tomorrow.setHours(24, 0, 0, 0);
  return tomorrow.getTime();
}

function scheduleDailyReset() {
  chrome.alarms.create(DAILY_RESET_ALARM, {
    when: nextMidnight(),
    periodInMinutes: 24 * 60
  });
}

function resetDailyQueue() {
  chrome.alarms.clear(NEXT_TASK_ALARM);
  chrome.storage.local.set({ queue: [], running: false, activeTask: null, interTaskWaitUntil: null, lockedTabId: null, lockedTabTitle: "", workMinutes: 0, workDate: currentDateKey(), timeLimitReached: false });
}

function clearLockBadge(tabId) {
  if (Number.isInteger(tabId)) chrome.tabs.sendMessage(tabId, { action: "CLEAR_LOCK_BADGE" }).catch(() => {});
}

function lockActiveCatalogueTab(callback) {
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (!tab?.id || !tab.url?.startsWith("https://catalougereport.lovable.app/")) {
      callback(false, "Catalogue Report ka jis tab ko use karna hai use active karke Start karein.");
      return;
    }
    chrome.storage.local.get(["lockedTabId"], ({ lockedTabId }) => {
      if (lockedTabId !== tab.id) clearLockBadge(lockedTabId);
      chrome.storage.local.set({ lockedTabId: tab.id, lockedTabTitle: tab.title || "Catalogue Report" }, () => {
        chrome.tabs.sendMessage(tab.id, { action: "SHOW_LOCK_BADGE" }).catch(() => {});
        callback(true);
      });
    });
  });
}

function stopForLockedTab(reason, status = "failed") {
  chrome.storage.local.get(["activeTask", "lockedTabId"], ({ activeTask, lockedTabId }) => {
    clearLockBadge(lockedTabId);
    chrome.alarms.clear(NEXT_TASK_ALARM);
    chrome.storage.local.set({ running: false, activeTask: null, interTaskWaitUntil: null, lockedTabId: null, lockedTabTitle: "" }, () => {
      if (activeTask) updateTaskStatus(activeTask.ticket, status, reason);
    });
  });
}

function notifyTimeLimit() {
  // Chrome notifications do not reliably support the extension's SVG icon.
  // Do not let an optional notification rejection stop the service worker.
  chrome.notifications.create("daily-time-limit", {
    type: "basic",
    iconUrl: chrome.runtime.getURL("icon.svg"),
    title: "Catalogue Auto",
    message: "Time limit exceeded for today. Please continue tomorrow."
  }).catch((error) => console.warn("Could not show time-limit notification:", error.message));
}

function processNextTask() {
  chrome.storage.local.get(["queue", "running", "extensionEnabled", "activeTask", "interTaskWaitUntil", "workMinutes", "workDate"], ({ queue = [], running, extensionEnabled, activeTask, interTaskWaitUntil, workMinutes = 0, workDate }) => {
    if (!running || extensionEnabled === false) return;
    if (Number(interTaskWaitUntil) > Date.now()) return;
    const savedTask = activeTask && queue.find((item) => item.ticket === activeTask.ticket && item.status === "running");
    // A browser restart can interrupt the content script, but not the task on
    // the website. Reopen the form and continue the same saved task.
    if (savedTask) {
      sendTask(savedTask);
      return;
    }
    const usedMinutes = workDate === currentDateKey() ? workMinutes : 0;
    const task = queue.find((item) => item.status === "pending");
    if (!task) {
      chrome.storage.local.set({ running: false });
      return;
    }
    const taskMinutes = Math.max(1, Number(task.wait) || 10);
    if (usedMinutes + taskMinutes > WORK_LIMIT_MINUTES) {
      chrome.storage.local.set({ running: false, workMinutes: usedMinutes, workDate: currentDateKey(), timeLimitReached: true });
      notifyTimeLimit();
      return;
    }
    task.status = "running";
    task.startedAt = Date.now();
    task.dueAt = task.startedAt + taskMinutes * 60 * 1000;
    chrome.storage.local.set({
      queue,
      activeTask: task,
      interTaskWaitUntil: null,
      workMinutes: usedMinutes + taskMinutes,
      workDate: currentDateKey(),
      timeLimitReached: false
    }, () => sendTask(task));
  });
}

function scheduleNextTask(completedTicket) {
  chrome.storage.local.get(["queue", "running", "extensionEnabled"], ({ queue = [], running, extensionEnabled }) => {
    if (!running || extensionEnabled === false || !queue.some((task) => task.status === "pending")) return;
    const completedTask = queue.find((task) => task.ticket === completedTicket);
    const gapMinutes = Math.max(0, Number(completedTask?.gapAfter) || 0);
    if (!gapMinutes) return processNextTask();
    const interTaskWaitUntil = Date.now() + gapMinutes * 60 * 1000;
    chrome.storage.local.set({ interTaskWaitUntil }, () => {
      chrome.alarms.create(NEXT_TASK_ALARM, { when: interTaskWaitUntil });
    });
  });
}

function sendTask(task) {
  chrome.storage.local.get(["lockedTabId"], ({ lockedTabId }) => {
    if (!Number.isInteger(lockedTabId)) {
      stopForLockedTab("Locked Catalogue tab was not selected.");
      return;
    }
    chrome.tabs.get(lockedTabId, (tab) => {
      if (chrome.runtime.lastError || !tab?.url?.startsWith("https://catalougereport.lovable.app/")) {
      stopForLockedTab("Locked Catalogue tab was closed or is unavailable.", "tab_closed");
        return;
      }
    // A new site task must begin from the dashboard. Opening /form/menu directly
    // skips the site's New Task action, so the timer is not started with the
    // queued Ticket ID and the operator has to enter it manually.
    if (!tab.url.includes("/dashboard")) {
      chrome.tabs.update(tab.id, { url: "https://catalougereport.lovable.app/dashboard" }, () => {
        if (chrome.runtime.lastError) {
          stopForLockedTab("Locked Catalogue tab could not be opened.", "tab_closed");
        }
      });
      return;
    }
    chrome.tabs.sendMessage(tab.id, { action: "FILL_FORM", task }, () => {
      if (chrome.runtime.lastError) {
        // The page may still be loading; content.js will resume the same task
        // when it becomes ready in this locked tab.
        console.warn("Waiting for locked Catalogue tab to finish loading:", chrome.runtime.lastError.message);
      }
    });
    });
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "START") {
    chrome.storage.local.get(["extensionEnabled"], ({ extensionEnabled }) => {
      if (extensionEnabled === false) return;
      lockActiveCatalogueTab((locked, reason) => {
        if (!locked) {
          chrome.runtime.sendMessage({ action: "START_REJECTED", reason });
          return;
        }
        chrome.storage.local.set({ running: true, interTaskWaitUntil: null, timeLimitReached: false }, processNextTask);
      });
    });
  }
  if (message.action === "CHANGE_LOCK") {
    chrome.storage.local.get(["running"], ({ running }) => {
      if (running) return;
      lockActiveCatalogueTab((locked, reason) => {
        if (!locked) chrome.runtime.sendMessage({ action: "LOCK_REJECTED", reason });
      });
    });
  }
  if (message.action === "PAUSE") {
    chrome.storage.local.get(["activeTask"], ({ activeTask }) => {
      chrome.storage.local.get(["lockedTabId"], ({ lockedTabId }) => {
        clearLockBadge(lockedTabId);
        chrome.alarms.clear(NEXT_TASK_ALARM);
        chrome.storage.local.set({ running: false, activeTask: null, interTaskWaitUntil: null, lockedTabId: null, lockedTabTitle: "" }, () => {
        if (activeTask) updateTaskStatus(activeTask.ticket, "pending");
        });
      });
    });
  }
  if (message.action === "SITE_STOPPED") {
    chrome.storage.local.get(["activeTask"], ({ activeTask }) => {
      if (!activeTask || activeTask.ticket !== message.ticket) return;
      chrome.storage.local.set({ running: false, activeTask: null }, () =>
        updateTaskStatus(message.ticket, "pending")
      );
    });
  }
  if (message.action === "SITE_SUBMIT_AND_STOP") {
    chrome.storage.local.get(["activeTask"], ({ activeTask }) => {
      if (!activeTask || activeTask.ticket !== message.ticket) return;
      chrome.storage.local.set({ running: false, activeTask: null }, () =>
        updateTaskStatus(message.ticket, "completed")
      );
    });
  }
  if (message.action === "COMPLETE") {
    chrome.storage.local.remove("activeTask", () => updateTaskStatus(message.ticket, "completed").then(() => scheduleNextTask(message.ticket)));
  }
  if (message.action === "FAILED") {
    // A failed form must never silently continue with the next ticket. Keep the
    // failed row and require the user to review/fix it before starting again.
    chrome.storage.local.get(["lockedTabId"], ({ lockedTabId }) => {
      clearLockBadge(lockedTabId);
      chrome.storage.local.set({ running: false, activeTask: null, lockedTabId: null, lockedTabTitle: "" }, () =>
        updateTaskStatus(message.ticket, "failed", message.reason || "Unknown error")
      );
    });
  }
  if (message.action === "IS_TAB_LOCKED") {
    chrome.storage.local.get(["lockedTabId"], ({ lockedTabId }) => {
      sendResponse({ locked: sender.tab?.id === lockedTabId });
    });
    return true;
  }
  if (message.action === "OFFLINE") {
    chrome.storage.local.get(["lockedTabId"], ({ lockedTabId }) => {
      if (lockedTabId === sender.tab?.id) stopForLockedTab("Internet connection was lost while this task was running.", "internet_failed");
    });
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(["extensionEnabled", "workMinutes", "workDate"], (data) => {
    chrome.storage.local.set({ extensionEnabled: data.extensionEnabled !== false, workMinutes: data.workMinutes || 0, workDate: data.workDate || currentDateKey(), timeLimitReached: false });
  });
  scheduleDailyReset();
});

chrome.runtime.onStartup.addListener(() => {
  scheduleDailyReset();
  // Chrome closing interrupts the task. Keep a visible record, but do not
  // restart it automatically when the browser comes back.
  chrome.storage.local.get(["activeTask"], ({ activeTask }) => {
    chrome.storage.local.set({ running: false, activeTask: null, lockedTabId: null, lockedTabTitle: "" }, () => {
      if (activeTask) updateTaskStatus(activeTask.ticket, "chrome_stopped", "Chrome was closed while this task was running.");
    });
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.local.get(["lockedTabId"], ({ lockedTabId }) => {
    if (tabId === lockedTabId) stopForLockedTab("Locked Catalogue tab was closed.", "tab_closed");
  });
});

// Keep the active task in sync when tasks are edited or removed from the popup.
// If the currently running row disappears, immediately continue with the rows
// that are still left in the queue.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.queue) return;
  chrome.storage.local.get(["queue", "activeTask", "running"], ({ queue = [], activeTask, running }) => {
    if (!activeTask) return;
    const stillRunning = queue.some((task) => task.ticket === activeTask.ticket && task.status === "running");
    if (stillRunning) return;
    chrome.storage.local.set({ activeTask: null }, () => {
      if (running) processNextTask();
    });
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === DAILY_RESET_ALARM) resetDailyQueue();
  if (alarm.name === NEXT_TASK_ALARM) chrome.storage.local.set({ interTaskWaitUntil: null }, processNextTask);
});
