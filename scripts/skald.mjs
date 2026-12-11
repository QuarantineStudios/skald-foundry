// Skald: record a session's game events for the recap, and send the world's names for the
// glossary (so transcripts spell NPCs and places right).
//
// Only the active GM's browser records, so nothing is logged twice. Every 30 s the log is
// saved into Foundry's data folder, under skald/<random code>/events-<UTC date>.json, where
// Skald's server fetches it (Foundry serves its data folder over HTTP; the random code in the
// "Skald link" is what keeps it private). The browser's localStorage holds a copy for 30 days
// (pruned after KEEP_DAYS), so events that weren't saved before Foundry stopped go up next
// time the GM opens the world. Not stored in the world itself: a world setting is re-sent to
// every client on each change. Chat messages still in the chat log are added at export time.
//
// Names (actors, scenes, journals, items) are saved the same way, as names.json, when the
// world loads and a minute after one is added, renamed or moved. Anything inside a folder the
// GM lists under "Folders to keep out of Skald" (or a folder inside one) never leaves Foundry.
//
// Never recorded: whispers (this includes GM rolls, which are whispered to the GM), blind
// rolls, hidden combatants. It never changes the world's documents; the only thing it writes is its own files.
//
// Systems: PF2e first, then Starfinder 2e (a PF2e fork, same flag layout under its own id),
// then the Cosmere RPG. Anything else gets the generic text of each message.

const ID = "skald";
const KEEP_DAYS = 30;
const MAX_TEXT = 400;

// Where each system keeps current HP. First path that exists on the actor wins.
const HP_PATHS = {
  pf2e: ["system.attributes.hp.value"],
  sf2e: ["system.attributes.hp.value"],
  "cosmere-rpg": ["system.resources.hea.value"], // unverified: check on a real world
};
const GENERIC_HP = ["system.attributes.hp.value", "system.resources.hea.value", "system.hp.value"];

const OUTCOMES = { criticalSuccess: "critical success", success: "success",
                   failure: "failure", criticalFailure: "critical failure" };

// ------------------------------------------------------------------ storage
const storeKey = () => `${ID}.events.${game.world.id}`;

function loadLog() {
  try { return JSON.parse(localStorage.getItem(storeKey()) ?? "[]"); }
  catch { return []; }
}

let log = [];
let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(storeKey(), JSON.stringify(log)); }
    catch (e) { console.warn("Skald: could not save the event log", e); }
  }, 1000);
}

const dirtyDays = new Set();
const dayOf = (ts) => ts.slice(0, 10); // UTC date of an ISO timestamp

function record(ev) {
  if (!isRecorder() || !game.settings.get(ID, "record")) return;
  if (ev.text) ev.text = clip(ev.text);
  ev.ts ??= new Date().toISOString();
  ev.id ??= `${ev.kind}-${foundry.utils.randomID()}`;
  log.push(ev);
  dirtyDays.add(dayOf(ev.ts));
  saveSoon();
}

// ------------------------------------------------------------------ helpers
const isRecorder = () => game.user.isGM && (game.users.activeGM ?? game.user) === game.user;

function clip(s) {
  s = String(s).replace(/\s+/g, " ").trim();
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1)}…` : s;
}

function htmlText(html) {
  if (!html) return "";
  const div = document.createElement("div");
  div.innerHTML = html;
  div.querySelectorAll("script, style, .dice-tooltip").forEach((n) => n.remove());
  return clip(div.textContent ?? "");
}

/** The heading of a roll's flavor ("Strike: Longsword"), else all of its text. */
function flavorLabel(html) {
  if (!html) return "";
  const div = document.createElement("div");
  div.innerHTML = html;
  const head = div.querySelector("h1, h2, h3, h4, header, .action");
  return clip((head ?? div).textContent ?? "");
}

function nameOf(uuid) {
  if (!uuid) return null;
  try { return fromUuidSync(uuid)?.name ?? null; } catch { return null; }
}

/** Non-GM users who own a document: who "plays" a token or combatant. */
function playersOf(doc) {
  const actor = doc?.actor ?? doc;
  if (!actor?.testUserPermission) return [];
  return game.users.filter((u) => !u.isGM && actor.testUserPermission(u, "OWNER")).map((u) => u.name);
}

function systemFlags(message) {
  const f = message.flags ?? {};
  return f[game.system.id] ?? f.pf2e ?? {};
}

// ------------------------------------------------------------------ chat → event
/** One chat message as an event, or null when it must not be recorded. */
function messageEvent(message) {
  if (message.whisper?.length || message.blind) return null;
  const author = message.author ?? message.user;
  const speaker = message.speaker?.alias || nameOf(message.speaker?.actor && `Actor.${message.speaker.actor}`)
    || author?.name || "Someone";
  const base = { id: `msg-${message.id}`, ts: new Date(message.timestamp).toISOString(),
                 actor: speaker, users: author && !author.isGM ? [author.name] : [] };
  const flags = systemFlags(message);
  const ctx = flags.context ?? {};
  const rolls = message.rolls ?? [];

  if (rolls.length) {
    const label = flavorLabel(message.flavor) || ctx.type || "roll";
    const total = rolls.map((r) => r.total).filter((t) => t !== undefined).join(" + ");
    const parts = [`${speaker}: ${label} = ${total}`];
    if (ctx.outcome && OUTCOMES[ctx.outcome]) parts.push(`(${OUTCOMES[ctx.outcome]})`);
    const target = nameOf(ctx.target?.token) ?? nameOf(ctx.target?.actor);
    if (target) parts.push(`vs ${target}`);
    return { ...base, kind: ctx.type === "damage-roll" ? "damage" : "roll", text: parts.join(" "),
             data: { type: ctx.type ?? null, outcome: ctx.outcome ?? null, total } };
  }

  const origin = flags.origin;
  // PF2e's "damage taken" card: the speaker is the one hit, and origin is the attacker's
  // weapon, so it must not read as the target using that item.
  if (ctx.type === "damage-taken" || flags.appliedDamage) {
    const healed = flags.appliedDamage?.isHealing;
    const who = nameOf(origin?.actor);
    const item = nameOf(origin?.uuid);
    const src = who && item ? `${who}'s ${item}` : (item || who);
    return { ...base, kind: "damage",
             text: `${speaker} ${healed ? "is healed" : "takes damage"}${src ? ` from ${src}` : ""}`,
             data: { type: healed ? "healing" : "damage-taken" } };
  }
  if (origin?.uuid) {
    const item = nameOf(origin.uuid);
    if (item) {
      const verb = origin.type === "spell" ? "casts" : "uses";
      return { ...base, kind: "item", text: `${speaker} ${verb} ${item}`, data: { type: origin.type } };
    }
  }

  const text = htmlText(message.content);
  if (!text) return null;
  const OOC = CONST.CHAT_MESSAGE_STYLES?.OOC ?? CONST.CHAT_MESSAGE_TYPES?.OOC;
  const ooc = (message.style ?? message.type) === OOC;
  return { ...base, kind: ooc ? "ooc" : "chat", text: `${speaker}: ${text}` };
}

// ------------------------------------------------------------------ combat
const visibleCombatants = (combat) => combat.combatants.filter((c) => !c.hidden);

function turnEvent(combat) {
  const c = combat.combatant;
  if (!c || c.hidden) return null;
  const users = playersOf(c);
  return { kind: "turn", actor: c.name, users,
           text: `Round ${combat.round}: ${c.name}'s turn` + (users.length ? ` (${users.join(", ")})` : ""),
           data: { round: combat.round, actor_uuid: c.actor?.uuid ?? null } };
}

function onUpdateCombat(combat, changes) {
  if (!("round" in changes || "turn" in changes) || !combat.started) return;
  const begun = log.some((e) => e.data?.combat === combat.id && e.data?.event === "start");
  if (!begun) {
    const names = visibleCombatants(combat).map((c) => c.name);
    if (!names.length) return; // an empty encounter clicked through: not a fight
    record({ kind: "combat", text: `Combat begins: ${names.join(", ")}`,
             data: { combat: combat.id, event: "start", combatants: names } });
  } else if ("round" in changes) {
    record({ kind: "round", text: `Round ${changes.round}`, data: { combat: combat.id } });
  }
  const t = turnEvent(combat);
  if (t) record(t);
}

function onDeleteCombat(combat) {
  const begun = log.some((e) => e.data?.combat === combat.id && e.data?.event === "start");
  if (!combat.started || !begun) return;
  setTimeout(() => uploadNow(), 500); // a fight just ended: send it now
  record({ kind: "combat", text: `Combat ends after ${combat.round} round${combat.round === 1 ? "" : "s"}`,
           data: { combat: combat.id, event: "end", rounds: combat.round } });
}

function onUpdateCombatant(combatant, changes) {
  if (changes.defeated === true && !combatant.hidden) {
    record({ kind: "defeated", actor: combatant.name, text: `${combatant.name} is defeated` });
  }
}

// ------------------------------------------------------------------ HP
const lastHp = new Map();

function hpOf(actor) {
  for (const p of HP_PATHS[game.system.id] ?? GENERIC_HP) {
    const v = foundry.utils.getProperty(actor, p);
    if (typeof v === "number") return v;
  }
  return null;
}

function seenByPlayers(actor) {
  if (actor.hasPlayerOwner) return true;
  const tokens = actor.getActiveTokens?.() ?? [];
  return tokens.some((t) => !t.document.hidden);
}

function onUpdateActor(actor) {
  const hp = hpOf(actor);
  if (hp === null) return;
  const before = lastHp.get(actor.uuid);
  lastHp.set(actor.uuid, hp);
  if (!seenByPlayers(actor)) return;
  if (hp <= 0 && (before === undefined || before > 0)) {
    record({ kind: "down", actor: actor.name, users: playersOf(actor), text: `${actor.name} drops to 0 HP` });
  } else if (hp > 0 && before !== undefined && before <= 0) {
    record({ kind: "up", actor: actor.name, users: playersOf(actor), text: `${actor.name} is back up (${hp} HP)` });
  }
}

// ------------------------------------------------------------------ scenes
function onUpdateScene(scene, changes) {
  if (changes.active === true) {
    record({ kind: "scene", text: `Scene: ${scene.navName || scene.name}`, data: { scene: scene.id } });
  }
}

// ------------------------------------------------------------------ upload to Foundry's data folder
const UPLOAD_EVERY_MS = 30 * 1000;
const FP = () => foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
const linkDir = () => `skald/${game.settings.get(ID, "linkToken")}`;
const linkUrl = () => `${window.location.origin}${foundry.utils.getRoute(linkDir())}`;
let uploading = false;
let uploadState = { ok: null, at: null, error: null, warned: false };

async function ensureDir(path) {
  try { await FP().createDirectory("data", path, {}); }
  catch (e) { if (!/exist/i.test(String(e?.message ?? e))) throw e; }
}

async function putJson(name, data) {
  const file = new File([JSON.stringify(data)], name, { type: "application/json" });
  const res = await FP().upload("data", linkDir(), file, {}, { notify: false });
  if (res === false || res?.status === "error") throw new Error(res?.message ?? "upload refused");
}

async function ensureLink() {
  if (!game.settings.get(ID, "linkToken")) {
    await game.settings.set(ID, "linkToken", foundry.utils.randomID(32));
  }
  await ensureDir("skald");
  await ensureDir(linkDir());
  await putJson("hello.json", { skald_link: 1, world: worldInfo(), created_at: new Date().toISOString() });
}

/** Save each changed day's events, merged with what's already there (another GM browser). */
async function uploadNow() {
  if (uploading || !dirtyDays.size || !isRecorder() || !game.settings.get(ID, "upload")) return;
  uploading = true;
  const days = [...dirtyDays];
  dirtyDays.clear();
  try {
    for (const day of days) {
      const name = `events-${day}.json`;
      const byId = new Map();
      try {
        const r = await fetch(foundry.utils.getRoute(`${linkDir()}/${name}`), { cache: "no-store" });
        if (r.ok) for (const e of (await r.json()).events ?? []) byId.set(e.id, e);
      } catch { /* first save of the day */ }
      for (const e of log) if (dayOf(e.ts) === day) byId.set(e.id, e);
      const events = [...byId.values()].sort((a, b) => a.ts.localeCompare(b.ts));
      await putJson(name, { skald_events: 1, exported_at: new Date().toISOString(),
                            world: worldInfo(), day, events });
    }
    uploadState = { ok: true, at: new Date().toISOString(), error: null, warned: false };
  } catch (e) {
    days.forEach((d) => dirtyDays.add(d)); // try again next round
    const warned = uploadState.warned;
    uploadState = { ok: false, at: uploadState.at, error: String(e?.message ?? e), warned: true };
    console.warn("Skald: could not save events to Foundry's data folder", e);
    if (!warned) ui.notifications.warn(`Skald: can't save game events to Foundry's data folder (${uploadState.error}). They're kept in this browser and retried.`);
  } finally {
    uploading = false;
  }
}

async function linkDialog() {
  const last = uploadState.at ? new Date(uploadState.at).toLocaleTimeString() : "not yet";
  const status = uploadState.ok === false ? `failing: ${uploadState.error}` : `last saved ${last}`;
  const content = `<p>Paste this link into <code>/foundry connect</code> in Discord, once per
    campaign. Skald fetches this session's game events from it. Keep it private: anyone with the
    link can read the events (never whispers or GM rolls).</p>
    <p><input type="text" readonly value="${linkUrl()}" style="width:100%" onclick="this.select()"></p>
    <p>If Foundry's address changes (a new IP), the link changes with it: copy it again and
    re-run <code>/foundry connect</code>. Events: ${status}.</p>`;
  const choice = await foundry.applications.api.DialogV2.wait({
    window: { title: "Skald link" }, content, rejectClose: false,
    buttons: [{ action: "copy", label: "Copy link", default: true },
              { action: "new", label: "Make a new link" }],
  });
  if (choice === "copy") {
    // Foundry's helper falls back to execCommand: navigator.clipboard is missing on plain http.
    try {
      if (game.clipboard?.copyPlainText) await game.clipboard.copyPlainText(linkUrl());
      else await navigator.clipboard.writeText(linkUrl());
      ui.notifications.info("Skald link copied.");
    } catch (e) {
      ui.notifications.warn("Skald: couldn't copy. Select the link in the box and copy it by hand.");
      linkDialog();
    }
  } else if (choice === "new") {
    await game.settings.set(ID, "linkToken", foundry.utils.randomID(32));
    await ensureLink();
    log.forEach((e) => dirtyDays.add(dayOf(e.ts)));
    await uploadNow();
    lastNames = null;
    await uploadNames();
    ui.notifications.info("Skald: new link made. Run /foundry connect with it; the old link's "
      + "folder can be deleted from Foundry's data folder (skald/).");
    linkDialog();
  }
}

// ------------------------------------------------------------------ export
function save(data, filename) {
  const fn = foundry.utils?.saveDataToFile ?? globalThis.saveDataToFile;
  fn(JSON.stringify(data, null, 1), "application/json", filename);
}

const worldInfo = () => ({ id: game.world.id, title: game.world.title, system: game.system.id,
                           system_title: game.system.title, system_version: game.system.version,
                           foundry_version: game.version });

export function exportEvents(hours = 8) {
  const since = Date.now() - hours * 3600 * 1000;
  const byId = new Map();
  for (const ev of log) if (Date.parse(ev.ts) >= since) byId.set(ev.id, ev);
  for (const m of game.messages) {
    if (m.timestamp < since || byId.has(`msg-${m.id}`)) continue;
    const ev = messageEvent(m);
    if (ev) byId.set(ev.id, ev);
  }
  const events = [...byId.values()].sort((a, b) => a.ts.localeCompare(b.ts));
  const data = { skald_events: 1, exported_at: new Date().toISOString(), world: worldInfo(),
                 since: new Date(since).toISOString(), events };
  const stamp = data.exported_at.slice(0, 16).replace(/[:T]/g, "-");
  save(data, `skald-events-${game.world.id}-${stamp}.json`);
  ui.notifications.info(`Skald: exported ${events.length} events from the last ${hours} h. `
    + "Upload the file with /foundry events in Discord.");
  return data;
}

// ------------------------------------------------------------------ names
const hiddenFolders = () => new Set(String(game.settings.get(ID, "hiddenFolders") ?? "")
  .split(",").map((f) => f.trim().toLowerCase()).filter(Boolean));

/** The world's names, leaving out anything in (or under) one of the GM's hidden folders. */
function namesData() {
  const hidden = hiddenFolders();
  const isHidden = (d) => {
    const f = d.folder;
    if (!f || !hidden.size) return false;
    return [f, ...(f.ancestors ?? [])].some((x) => hidden.has(String(x.name).toLowerCase()));
  };
  const keep = (coll) => coll.filter((d) => !isHidden(d));
  const folder = (d) => d.folder?.name ?? null;
  return {
    skald_export: 1, exported_at: new Date().toISOString(), world: worldInfo(),
    actors: keep(game.actors).map((a) => ({ name: a.name, type: a.type, folder: folder(a),
                                            hasPlayerOwner: a.hasPlayerOwner })),
    scenes: keep(game.scenes).map((s) => ({ name: s.navName || s.name, folder: folder(s) })),
    journal: keep(game.journal).map((j) => ({ name: j.name, folder: folder(j) })),
    items: keep(game.items).map((i) => ({ name: i.name, type: i.type, folder: folder(i) })),
  };
}

const NAMES_DELAY_MS = 60 * 1000;
let namesTimer = null;
let lastNames = null; // what was last saved, minus the timestamp: skip unchanged saves

const sendNames = () => isRecorder() && game.settings.get(ID, "upload")
  && game.settings.get(ID, "uploadNames");

/** Save names.json into the link folder if the names changed since the last save. */
async function uploadNames() {
  if (!sendNames()) return;
  const data = namesData();
  const key = JSON.stringify({ ...data, exported_at: null });
  if (key === lastNames) return;
  try {
    await putJson("names.json", data);
    lastNames = key;
  } catch (e) {
    console.warn("Skald: could not save the world's names to Foundry's data folder", e);
  }
}

function namesSoon(delay = NAMES_DELAY_MS) {
  if (!sendNames()) return;
  clearTimeout(namesTimer);
  namesTimer = setTimeout(uploadNames, delay);
}

export function exportNames() {
  const data = namesData();
  save(data, `skald-${game.world.id}.json`);
  ui.notifications.info(`Skald: exported ${data.actors.length} actors, ${data.scenes.length} scenes, `
    + `${data.journal.length} journals, ${data.items.length} items. Upload with /foundry names.`);
  return data;
}

async function exportEventsDialog() {
  const content = `<p>Export the game events of the last few hours for Skald's recap.
    Whispers, blind rolls, GM rolls and hidden combatants are never included.</p>
    <div class="form-group"><label>Hours</label>
    <input type="number" name="hours" value="8" min="1" max="${KEEP_DAYS * 24}"></div>`;
  const hours = await foundry.applications.api.DialogV2.prompt({
    window: { title: "Skald: export session events" }, content,
    ok: { label: "Export", callback: (_e, button) => button.form.elements.hours.valueAsNumber },
    rejectClose: false,
  });
  if (hours > 0) exportEvents(hours);
}

// Settings menus construct the class and call render(). Foundry only accepts a FormApplication
// or ApplicationV2 subclass here (v13+ throws otherwise, and the throw stops the menus after
// it), so each one is an ApplicationV2 that runs its action instead of drawing a window.
// Built inside init, where foundry.applications is sure to exist.
const menuClass = (action) => class extends foundry.applications.api.ApplicationV2 {
  async render() { action(); return this; }
};

// ------------------------------------------------------------------ setup
Hooks.once("init", () => {
  game.settings.register(ID, "record", {
    name: "Record game events", scope: "world", config: true, type: Boolean, default: true,
    hint: "Rolls, combat, scene changes and characters dropping to 0 HP, kept in the GM's "
      + "browser for the recap. Whispers, blind and GM rolls are never recorded.",
  });
  game.settings.register(ID, "upload", {
    name: "Send events to Skald", scope: "world", config: true, type: Boolean, default: true,
    hint: "Save the event log into Foundry's data folder every 30 seconds, where Skald fetches it.",
  });
  game.settings.register(ID, "uploadNames", {
    name: "Send names to Skald", scope: "world", config: true, type: Boolean, default: true,
    hint: "Save the world's actor, scene, journal and item names next to the events, so "
      + "transcripts and recaps spell them right. Updated a minute after a change.",
    onChange: () => namesSoon(1000),
  });
  game.settings.register(ID, "hiddenFolders", {
    name: "Folders to keep out of Skald", scope: "world", config: true, type: String, default: "",
    hint: "Comma-separated folder names (e.g. GM Secrets, Act 3). Nothing inside them, or in "
      + "folders under them, is sent to Skald or included in Export names.",
    onChange: () => namesSoon(1000),
  });
  game.settings.register(ID, "linkToken", { scope: "world", config: false, type: String, default: "" });
  game.settings.registerMenu(ID, "link", {
    name: "Skald link", label: "Show link", icon: "fas fa-link", restricted: true,
    hint: "The link to paste into /foundry connect in Discord.", type: menuClass(linkDialog),
  });
  game.settings.registerMenu(ID, "exportEvents", {
    name: "Session events", label: "Export events", icon: "fas fa-file-export", restricted: true,
    hint: "Fallback if the link doesn't work: download the events, then /foundry events in Discord.",
    type: menuClass(exportEventsDialog),
  });
  game.settings.registerMenu(ID, "exportNames", {
    name: "Names", label: "Export names", icon: "fas fa-spell-check", restricted: true,
    hint: "Fallback if the link doesn't work: download the names, then /foundry names in Discord.",
    type: menuClass(exportNames),
  });
});

Hooks.once("ready", () => {
  if (!game.user.isGM) return;
  const cutoff = Date.now() - KEEP_DAYS * 86400 * 1000;
  log = loadLog().filter((e) => Date.parse(e.ts) >= cutoff);
  saveSoon();
  for (const a of game.actors) { const hp = hpOf(a); if (hp !== null) lastHp.set(a.uuid, hp); }
  game.modules.get(ID).api = { exportEvents, exportNames, uploadNow, uploadNames, linkUrl,
                               log: () => log };
  if (isRecorder() && game.settings.get(ID, "upload")) {
    // Anything from the last two days that may not have reached Foundry before it stopped.
    const since = new Date(Date.now() - 2 * 86400 * 1000).toISOString();
    log.filter((e) => e.ts >= since).forEach((e) => dirtyDays.add(dayOf(e.ts)));
    ensureLink().then(uploadNow).then(uploadNames).catch((e) => {
      console.warn("Skald: could not set up the Skald link folder", e);
      ui.notifications.warn("Skald: can't write to Foundry's data folder, so Skald can't "
        + "fetch game events. Use Export events instead.");
    });
    setInterval(uploadNow, UPLOAD_EVERY_MS);
  }

  Hooks.on("createChatMessage", (m) => { const ev = messageEvent(m); if (ev) record(ev); });
  Hooks.on("updateCombat", onUpdateCombat);
  Hooks.on("deleteCombat", onDeleteCombat);
  Hooks.on("updateCombatant", onUpdateCombatant);
  Hooks.on("updateActor", onUpdateActor);
  Hooks.on("updateScene", onUpdateScene);
  // Names: an add, rename, move or delete of a named document (or a folder) re-sends them.
  // Updates count only when they touch a name, folder or owner, so HP changes in a fight
  // don't keep pushing the save back.
  const NAME_FIELDS = ["name", "navName", "folder", "ownership", "parent"];
  for (const doc of ["Actor", "Scene", "JournalEntry", "Item", "Folder"]) {
    Hooks.on(`create${doc}`, () => namesSoon());
    Hooks.on(`delete${doc}`, () => namesSoon());
    Hooks.on(`update${doc}`, (_d, changes) => {
      if (NAME_FIELDS.some((f) => f in (changes ?? {}))) namesSoon();
    });
  }
});
