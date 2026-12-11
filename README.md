# Skald for Foundry VTT

Records what happens at the table (rolls, combat rounds and turns, characters dropping to
0 HP, scene changes, chat) so Skald's session recaps
know who fought what and how it went. Foundry v12 or later. Written for Pathfinder 2e first, then Starfinder 2e and the Cosmere RPG; other systems get each chat message's text.

**Never recorded:** whispers (this includes GM rolls), blind rolls, hidden combatants.
The module never changes your world. It saves its own event files into Foundry's data
folder (`skald/<random code>/`), where your Skald server fetches them.

## Install

In Foundry's Setup screen: **Add-on Modules → Install Module**, paste this into
**Manifest URL**, and press **Install**:

```
https://github.com/QuarantineStudios/skald-foundry/releases/latest/download/module.json
```

Then, in your world: **Game Settings → Manage Modules → Skald**.

## Connect to Skald

**Game Settings → Configure Settings → Skald → Show link**, copy the link and paste it into
`/foundry connect` in your Discord server. Keep the link private: anyone with it can read
the event files. If Foundry's address changes, copy the link again and re-run
`/foundry connect`. **Make a new link** retires the old one (delete the old folder under
`skald/` in Foundry's data folder).

Once connected, the module also keeps Skald up to date with your world's names (actors,
scenes, journal entries, items), so transcripts and recaps spell your NPCs and places right.
They're saved as `names.json` next to the events when the world loads and a minute after you
add, rename or move something. To keep spoilers out, list folders under **Folders to keep
out of Skald** (e.g. `GM Secrets, Act 3`): nothing in them, or in folders under them, is sent.
Turn it off with **Send names to Skald**.

If Skald can't reach your Foundry, use **Export events** after the game and upload the
file with `/foundry events` instead, and **Export names** with `/foundry names`.

---

This repository is published from the Skald project; changes made here are overwritten by
the next release.
