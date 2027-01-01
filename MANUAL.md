# Triumph Tracker 2.0 user manual

[Main page](README.md) · [Keyboard](KEYBOARD.md) · [Composer](COMPOSER.md)

## First pattern

Open Help → Demo for a playable example, then press Space to stop. Select sample 03, press F1 and play the Z row. With Edit off, playing only auditions the instrument. To write a note, put the cursor in the note column, enable Edit with Space, and play a key. Set Step to choose how many rows to advance. Tab moves to the next track. Start with a step of four for a regular pulse.

A song position points to a pattern. Each pattern has 64 rows and four channels. A cell contains a note, a hexadecimal sample number and an effect with two parameter digits. Sample 00 keeps the current instrument. A new note can interrupt the sound already on that channel. Use another channel for overlapping sounds.

Pattern repeats the current pattern. Play follows the order list. Record writes while playback advances. Lower the tempo to rehearse. Use the position and pattern controls to reuse a pattern, or clone it before editing one occurrence independently.

## Open, save and recover

- **Load** opens a local file. You can also drop a MOD on the editor. Save unsaved edits before confirming replacement. Use MOD Doctor for a compatibility report and work on a repaired copy when suggested.
- **Disk Op.** switches between modules and samples. DH0 is browser storage for this site and profile. Name your MOD and save it. Export a real MOD file for transfer to an Amiga or another computer.
- Back up DH0 to a file and test Restore in another profile. Export important Seed Bank versions separately. Recovery is a checkpoint, not permanent storage. Clearing site data can erase local work.
- To export a mix choose WAV, FLAC, M4A or MP3. Keep the MOD for further editing. A stereo mix does not contain the editable rows.
- Install from the browser once Help shows Ready offline. Save your song and close all open instances to activate a waiting update.

## Instruments

Choose an empty slot. In Disk Op. open Samples to import sound data, extract an instrument from a module or browse TR0 by category. Preview it before loading. Copy to DH0 makes a reusable library copy. TR0 is read-only. On a MIDI-capable browser, connect the device, grant access in the MIDI panel and select the input and channel before arming Record.

In Sampler drag to select part of a waveform. Zoom in before trimming or adjusting a loop. Compare its start and end at different pitches. Volume and finetune apply wherever the sample is used. Keep a copy before destructive changes. A four-channel module has 31 sample slots.

## Arrangement and repair

Open Edit Op. → Tools. Mark a block with Ctrl+B where a selection is useful. Compare previews before choosing Use. Check Help → Effects for a playable example and the parameter range of each command. For compatibility with classic players keep notes in the traditional three octaves. Extended notes may sound different on original hardware.

## Reference by control

**Polish MOD** — Open Composer / Sounds / Polish after loading a song. Compare A Original and B Improved. Use applies the sound to every occurrence of the selected samples. Edit Op. / Undo restores them.

**Edit Op.** — Transpose track or pattern. Notes outside C-1 to B-3 stay unchanged. Choose VU track, scope or off and Triumph or ProTracker colors.

**Edit Op. > Tools** — Keep Last remembers your last 16, 32 or 64 rows on piano keys or MIDI, even while stopped. Leave Edit and Record off. Stop keeps the take. Save Riff keeps it on DH0 with optional samples.

**Riff Library** — Mark a block with Ctrl+B or save the current track from the cursor. Auto reuses matching sounds. Mix skips occupied cells. Listen before Use. Undo restores notes and samples together.

**Hot Swap** — Choose a sample slot, then compare A and B on a block or pattern. Use replaces that slot throughout the song. Undo in Edit Op.

**Channel Doctor** — Scan a pattern or song. A question mark indicates a possible cut. Listen or Solo, then Go To for manual editing.

**Loop Finder** — Compare loops within a sample or selection at different pitches. Use sets the loop. Undo in Sampler.

**Fit Rows / Tune Assist** — Sampler / Bank. Fit an entire sound or its marked range to a row count at the displayed tempo. Pitch changes with length. Tune Assist measures the selection, loop or sustained tone against A440 and tunes the whole instrument. Result shows estimated pitch after MOD rounding and finetune. Short loops may repeat before resampling. New sample keeps the original.

**Breakbeat** — Detect keeps the lead-in before the first attack. Click to add markers and drag to adjust. Z S X D and the upper keys audition slices. 9xx starts at 256-byte boundaries and plays until interrupted. If 9xx cuts an attack, choose Separate for isolated samples and EDx delays. Split SMP installs slices only. Rhythm previews the track from the cursor. Write uses empty cells.

**Loop A-B** — POS / Song tools. Set endpoints by position and row. Loop returns to Edit. Changes are heard on the next loop boundary once ready. Space stops. Loop markers are temporary.

**Song Arranger** — Select From and To, then insert before a position or append at the end. Copy and Repeat share patterns. Clone makes independent patterns. Move relocates the selection. Check Bxx changes, select a position and Listen before Use.

**System** — Click Quadrascope for Spectrum. Setup / System saves and loads Triumph config, switches pointer colors, disk light, disk sound and the 320 by 256 layout. Setup / Palette edits RGB colors.

**Right mouse** — Hold on a scope for temporary solo. Right-click Play, Pattern or Record to start at the cursor (the Triumph profile swaps Play and Pattern), Disk Op. for Samples, or step arrows for larger changes.

**PLST** — POS / Names labels patterns on DH0. PSET-ED adds drawers as ST-01 to ST-FF. PLST filters up to three disks and shows sample sizes. In Disk Op. / Page 2 use DF0: / Add to PLST to copy disk samples, or Sessions / Track / Pattern for raw MOD rows.

**Clear** — Clear Song keeps instruments. Clear Samples keeps the notes. Clear All resets both. Undo restores the previous state for each of these commands.

**Sampler Bank** — Swap Buffer exchanges audio with the copied range and clears the loop. Modulate varies the read speed. Kill SMP removes an instrument but keeps the notes.

**Multi** — Cycle plays selected channels. Custom follows CH to CH routes. When a channel repeats, editing advances by one edit step.

**More >** — Open Edit Op. / Page 2 / More for Block, Find, Bank and Song. Loop Block and Step Play audition rows on all four channels from a fresh start. Space stops. Mix to SMP bounces selected channels into a free slot at C-2. Vol Ramp writes Cxx. Rotate wraps rows. Find counts explicit sample numbers.

**Bank** — In Sampler, Bank splits samples, swaps slots and generates looped waves. Draw wave enables drawing until Done. Undo strokes in Sampler. Undo bank and pattern changes in Edit Op.

**Song tools** — POS shows song time and pattern usage via Song tools. Song Message edits the 31 sample names. Open MOD and Load Pattern assign a new pattern to this position. Import copies referenced samples to free slots.

**Macros** — Choose a digit and Store a three-digit effect. Shift + digit stores the row effect. Alt + digit inserts it. With the Triumph profile, use Shift + digit to insert. Read row copies the current effect into the selectors.

**Drum Pad** — Keyboard lets you map keypad digits to samples and notes. Press a keypad digit there to audition. Enable Drum Pad to play and record in the pattern.

**Pattern** — Expand, shrink or reverse the track, pattern or marked rows. Swap tracks exchanges two channels. Copy FX and Paste FX use full channels.

**Setup** — Open Setup from the main screen for MIDI, keyboard and playback settings. Amiga, Phones and Mono control monitoring. Preferences are local. Chip RAM shows the selected budget minus MOD size. The operating system and player also use memory on a real Amiga.

**VU Style** — Setup / VU selects track, scope or off. VU Style changes the colors. Original has solid bars. LED has 24 segments. Custom uses five colors from bottom to top, left to right.

**MIDI In** — In Setup choose Note or Velocity and a channel. Velocity writes Cxx in Edit. Close Setup and press F1 for middle C at C-2.

**Performance** — Keyboard / Performance sets repeat delay and interval (Caps Lock), custom splits and optional MIDI transport (notes 24, 25, 26 for Play, Stop, Record). Enable MIDI in Setup.

**Sample pad** — Backslash cycles sample select, play/record and preview. Alt + pad edits pitch. With Drum Pad off, / * - +, 7 8 9 decimal, 4 5 6, 1 2 3 select 01-0E. Shift+0 selects 0F. Enter selects 10. Hold Enter for 11-1F (0 = 1F). 0 alone enables sample 00.

**Row tools** — Edit / Row tools recalls a block or clears to track end. Alt+Quote, Alt+= and Alt+- copy FX above unchanged or adjusted. Ctrl+Enter pushes FX, Ctrl+Backspace pulls them. TransDel clears out-of-range notes.

**Sampler PT** — Tools / Loop / Vol / PT. Click the waveform or enter a hex byte POS for CutBeg and Echo POS. H halves the mix, C allows clipping. PT Boost adds treble. PT X-Fade mixes with reversed audio.

**Rec SMP** — Open Sampler and choose Rec SMP. Set pitch before recording. Stop REC, then Listen and Use SMP to keep the mono take. Back discards it. Recording and MIDI need HTTPS or localhost.

**MOD Doctor** — Disk Op. / Page 2 / Check scans the song. Open MOD Doctor and Scan files to inspect one or more MODs. Details shows pattern, row and channel. Report TXT saves the results. Repair copy disables invalid loops and limits sample volume to 64. Review other warnings manually.

**Sampler** — With Amiga keys enabled, F3 cuts, F4 copies and F5 pastes.

**Amiga keys** — On by default. Toggle in Edit Op. Tap right Shift alone to record. Ctrl+Left / Right selects next / previous sample. Alt / Ctrl + F6–F10 plays / records from a bookmark.
