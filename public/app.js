const programList = document.getElementById("programList");
const availableList = document.getElementById("availableList");
const bookedList = document.getElementById("bookedList");
const scheduleList = document.getElementById("scheduleList");
const scheduleLead = document.getElementById("scheduleLead");
const meta = document.getElementById("meta");
const refreshBtn = document.getElementById("refreshBtn");
const credCheckBtn = document.getElementById("credCheckBtn");
const credStatus = document.getElementById("credStatus");
const credLabel = document.getElementById("credLabel");
const credDetail = document.getElementById("credDetail");
const toast = document.getElementById("toast");
const profileSwitcher = document.getElementById("profileSwitcher");

let state = null;
let activeProfileId = localStorage.getItem("courtBookerProfile") || "";
let countdownTimer = null;
let credPollTimer = null;

function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  toast.classList.add("show");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => {
    toast.classList.remove("show");
  }, 2400);
}

function fmtWhen(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function fmtCountdown(ms) {
  if (ms <= 0) return "now";
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${String(s).padStart(2, "0")}s`;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

function statusLabel(status) {
  return String(status || "unknown").replaceAll("_", " ");
}

function profileQuery(extra = {}) {
  const params = new URLSearchParams(extra);
  if (activeProfileId) params.set("profile", activeProfileId);
  const q = params.toString();
  return q ? `?${q}` : "";
}

async function loadDashboard() {
  const res = await fetch(`/api/dashboard${profileQuery()}`);
  if (!res.ok) throw new Error(`Failed to load dashboard (${res.status})`);
  state = await res.json();
  if (state.activeProfile?.id) {
    activeProfileId = state.activeProfile.id;
    localStorage.setItem("courtBookerProfile", activeProfileId);
  }
  render();
}

function renderProfiles() {
  const profiles = state?.profiles || [];
  if (!profiles.length) {
    profileSwitcher.innerHTML = "";
    profileSwitcher.hidden = true;
    return;
  }
  profileSwitcher.hidden = false;
  profileSwitcher.innerHTML = profiles
    .map((p) => {
      const selected = p.id === activeProfileId;
      const level = p.credentials?.level || "yellow";
      return `<button type="button" class="profile-tab ${p.enabled ? "" : "off"}" role="tab" data-profile="${escapeAttr(p.id)}" aria-selected="${selected ? "true" : "false"}">
        <span class="mini-dot ${escapeAttr(level)}" aria-hidden="true"></span>
        ${escapeHtml(p.name)}
      </button>`;
    })
    .join("");
}

function renderSchedule() {
  const schedule = state.schedule || [];
  const next = state.nextScheduled;
  const who = state.activeProfile?.name;
  if (next?.willRun) {
    scheduleLead.textContent = `${who ? who + ": " : ""}Next attempt ${fmtWhen(next.attemptAt)} for ${next.playWeekday} ${next.playDate}.`;
  } else if (next) {
    scheduleLead.textContent =
      "Upcoming window days are listed below — enable a program to queue a booking.";
  } else {
    scheduleLead.textContent = "No upcoming matched program days in range.";
  }

  if (!schedule.length) {
    scheduleList.innerHTML = `<li class="empty">Nothing scheduled yet.</li>`;
    return;
  }

  const nextAttemptIso = next?.willRun ? next.attemptAt : null;

  scheduleList.innerHTML = schedule
    .map((item) => {
      const isNext = nextAttemptIso && item.attemptAt === nextAttemptIso;
      const names = item.programs
        .map(
          (p) =>
            `<span class="${p.enabled ? "on" : "off"}">${escapeHtml(p.name)} ${escapeHtml(p.startTime)}</span>`,
        )
        .join("");
      const countdown = isNext
        ? `<div class="countdown" data-attempt="${escapeAttr(item.attemptAt)}">${fmtCountdown(new Date(item.attemptAt) - Date.now())}</div>`
        : item.willRun
          ? `<span class="badge available">queued</span>`
          : `<span class="badge">paused</span>`;
      return `<li class="${isNext ? "next-up" : ""}">
        <div>
          <div class="schedule-when">Books at ${escapeHtml(fmtWhen(item.attemptAt))}</div>
          <div class="schedule-play">For ${escapeHtml(item.playWeekday)} ${escapeHtml(item.playDate)} play</div>
          <div class="schedule-programs">${names}</div>
        </div>
        ${countdown}
      </li>`;
    })
    .join("");

  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    for (const el of scheduleList.querySelectorAll("[data-attempt]")) {
      el.textContent = fmtCountdown(new Date(el.dataset.attempt) - Date.now());
    }
  }, 1000);
}

function render() {
  if (!state) return;
  const { selections, dashboard, programs, targetDate, nextWindowOpen, refreshing } =
    state;

  renderProfiles();

  const who = state.activeProfile?.name;
  meta.textContent = [
    who ? `Profile: ${who}` : null,
    `Target +${state.bookingWindowDays}d: ${targetDate}`,
    `Next open: ${fmtWhen(nextWindowOpen)}`,
    dashboard.refreshedAt
      ? `Last refresh: ${fmtWhen(dashboard.refreshedAt)}`
      : "Not refreshed from CourtReserve yet",
  ]
    .filter(Boolean)
    .join(" · ");

  refreshBtn.disabled = Boolean(refreshing);
  renderCredentials(state.credentials);
  renderSchedule();

  programList.innerHTML = programs
    .map((p) => {
      const on = selections.programs[p.name] !== false;
      const days = p.weekdays.join(", ");
      return `<li>
        <label>
          <input type="checkbox" data-kind="program" data-name="${escapeAttr(p.name)}" ${on ? "checked" : ""} />
          <div class="item-main">
            <div class="item-title">${escapeHtml(p.name)}</div>
            <div class="item-sub">${escapeHtml(days)} · ${escapeHtml(p.startTime)}–${escapeHtml(p.endTime)}</div>
          </div>
          <span class="badge ${on ? "available" : ""}">${on ? "auto" : "off"}</span>
        </label>
      </li>`;
    })
    .join("");

  const upcoming = (dashboard.events || []).filter((e) => e.status !== "booked");
  const bookedFromEvents = (dashboard.events || []).filter((e) => e.status === "booked");
  const booked = [...(dashboard.booked || []), ...bookedFromEvents].filter(
    (e, i, arr) => arr.findIndex((x) => x.id === e.id) === i,
  );

  availableList.innerHTML = upcoming.length
    ? upcoming.map((e) => sessionRow(e, true)).join("")
    : `<li class="empty">No upcoming sessions yet. Hit refresh after signing in.</li>`;

  bookedList.innerHTML = booked.length
    ? booked.map((e) => sessionRow(e, false)).join("")
    : `<li class="empty">Nothing marked booked yet. Refresh pulls My Bookings when possible.</li>`;

  if (dashboard.refreshError) {
    showToast(dashboard.refreshError);
  }
}

function renderCredentials(credentials) {
  if (!credentials) {
    credStatus.className = "cred-status yellow";
    credLabel.textContent = "Credentials";
    credDetail.textContent = "Status unavailable";
    return;
  }

  const level = credentials.checking ? "yellow" : credentials.level || "yellow";
  credStatus.className = `cred-status ${level}`;
  credLabel.textContent = credentials.checking
    ? "Checking login…"
    : credentials.label || "Credentials";

  const bits = [];
  if (credentials.emailMasked) bits.push(credentials.emailMasked);
  if (credentials.detail) bits.push(credentials.detail);
  if (credentials.checkedAt && !credentials.checking) {
    bits.push(`Checked ${fmtWhen(credentials.checkedAt)}`);
  }
  if (
    credentials.level === "yellow" &&
    /cloudflare|blocked/i.test(credentials.detail || "")
  ) {
    bits.push(
      `On your Mac run ./scripts/chrome-login.sh --profile ${activeProfileId || "default"}`,
    );
  }
  credDetail.textContent = bits.join(" · ") || "—";
  credCheckBtn.disabled = Boolean(credentials.checking);
}

async function pollCredentialsWhileChecking() {
  if (credPollTimer) clearInterval(credPollTimer);
  credPollTimer = setInterval(async () => {
    try {
      const res = await fetch(`/api/credentials${profileQuery()}`);
      if (!res.ok) return;
      const credentials = await res.json();
      if (state) state.credentials = credentials;
      renderCredentials(credentials);
      if (!credentials.checking && credentials.level !== "yellow") {
        clearInterval(credPollTimer);
        credPollTimer = null;
      }
    } catch {
      // ignore transient poll errors
    }
  }, 1500);
}

function sessionRow(e, selectable) {
  const checkbox = selectable
    ? `<input type="checkbox" data-kind="event" data-id="${escapeAttr(e.id)}" ${e.selected ? "checked" : ""} />`
    : `<input type="checkbox" checked disabled aria-label="Booked" />`;
  return `<li>
    <label>
      ${checkbox}
      <div class="item-main">
        <div class="item-title">${escapeHtml(e.title || e.program)}</div>
        <div class="item-sub">${escapeHtml(e.weekday || "")} ${escapeHtml(e.date)} · ${escapeHtml(e.startTime)}${e.endTime ? "–" + escapeHtml(e.endTime) : ""}${e.detail ? " · " + escapeHtml(e.detail) : ""}</div>
      </div>
      <span class="badge ${escapeAttr(e.status)}">${escapeHtml(statusLabel(e.status))}</span>
    </label>
  </li>`;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeAttr(s) {
  return escapeHtml(s).replaceAll("`", "&#96;");
}

async function patchSelections(patch) {
  const res = await fetch(`/api/selections${profileQuery()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...patch, profile: activeProfileId }),
  });
  if (!res.ok) throw new Error("Could not save selection");
  const data = await res.json();
  state.selections = data.selections;
  render();
  showToast("Queue updated");
}

profileSwitcher.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("[data-profile]");
  if (!btn) return;
  const id = btn.dataset.profile;
  if (!id || id === activeProfileId) return;
  activeProfileId = id;
  localStorage.setItem("courtBookerProfile", id);
  try {
    await loadDashboard();
    showToast(`Switched to ${state.activeProfile?.name || id}`);
  } catch (err) {
    showToast(err.message || "Could not switch profile");
  }
});

programList.addEventListener("change", async (ev) => {
  const input = ev.target;
  if (!(input instanceof HTMLInputElement) || input.dataset.kind !== "program") return;
  try {
    await patchSelections({ programs: { [input.dataset.name]: input.checked } });
  } catch (err) {
    input.checked = !input.checked;
    showToast(err.message || "Save failed");
  }
});

availableList.addEventListener("change", async (ev) => {
  const input = ev.target;
  if (!(input instanceof HTMLInputElement) || input.dataset.kind !== "event") return;
  try {
    await patchSelections({ events: { [input.dataset.id]: input.checked } });
    const event = state.dashboard.events.find((e) => e.id === input.dataset.id);
    if (event) event.selected = input.checked;
  } catch (err) {
    input.checked = !input.checked;
    showToast(err.message || "Save failed");
  }
});

async function readJson(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    const snippet = text.replace(/\s+/g, " ").trim().slice(0, 120);
    throw new Error(
      res.status >= 500
        ? `Server/proxy error (${res.status}). ${snippet || "Empty body"}`
        : `Unexpected response (${res.status}). ${snippet || "Not JSON"}`,
    );
  }
}

async function waitForRefreshDone(timeoutMs = 5 * 60 * 1000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 2000));
    const res = await fetch(`/api/dashboard${profileQuery()}`);
    const data = await readJson(res);
    if (!res.ok) throw new Error(data.error || `Dashboard poll failed (${res.status})`);
    state = data;
    render();
    if (!data.refreshing) return data;
  }
  throw new Error("Refresh is still running — try again in a minute");
}

refreshBtn.addEventListener("click", async () => {
  refreshBtn.disabled = true;
  refreshBtn.textContent = "Refreshing…";
  try {
    const res = await fetch(`/api/refresh${profileQuery()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: activeProfileId }),
    });
    const data = await readJson(res);
    if (res.status === 409 || data.refreshing) {
      showToast("Refresh already running — waiting…");
    } else if (!res.ok) {
      throw new Error(data.error || "Refresh failed");
    } else {
      showToast("Refresh started…");
    }
    if (data.dashboard) state.dashboard = data.dashboard;
    render();
    const final = await waitForRefreshDone();
    const credRes = await fetch(`/api/credentials${profileQuery()}`);
    if (credRes.ok) state.credentials = await readJson(credRes);
    render();
    showToast(
      final.dashboard?.refreshError
        ? final.dashboard.refreshError
        : "Synced with CourtReserve",
    );
  } catch (err) {
    showToast(err.message || "Refresh failed");
  } finally {
    refreshBtn.textContent = "Refresh from CourtReserve";
    refreshBtn.disabled = false;
  }
});

credCheckBtn.addEventListener("click", async () => {
  credCheckBtn.disabled = true;
  renderCredentials({
    level: "yellow",
    label: "Checking login…",
    detail: "Signing in to CourtReserve",
    emailMasked: state?.credentials?.emailMasked ?? null,
    checkedAt: null,
    checking: true,
  });
  pollCredentialsWhileChecking();
  try {
    const res = await fetch(`/api/credentials/check${profileQuery()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile: activeProfileId }),
    });
    const data = await res.json();
    if (!res.ok && !data.credentials) {
      throw new Error(data.error || "Credential check failed");
    }
    if (state) state.credentials = data.credentials;
    renderCredentials(data.credentials);
    showToast(
      data.credentials?.level === "green"
        ? "CourtReserve login OK"
        : data.credentials?.detail || "Login check finished",
    );
    await loadDashboard();
  } catch (err) {
    showToast(err.message || "Credential check failed");
  } finally {
    credCheckBtn.disabled = false;
    if (credPollTimer) {
      clearInterval(credPollTimer);
      credPollTimer = null;
    }
  }
});

loadDashboard()
  .then(() => {
    if (state?.credentials?.level === "yellow" && !state.credentials.checkedAt) {
      pollCredentialsWhileChecking();
    }
  })
  .catch((err) => {
    meta.textContent = err.message || "Failed to load";
    showToast(meta.textContent);
  });
