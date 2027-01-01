# Composer and sample generation

[Back to the manual](MANUAL.md)

Open **Edit Op. → Page 2 → Composer**. The classic editor works without any model. For model inference use a WebGPU-capable browser on HTTPS or localhost. Check available device memory and browser storage before downloading large files. Use your own recordings or authorized material.

## From a blank song

1. Choose Song. Load the supported YuE2 model with the model controls. Keep the model available locally. For a first comparison try eight patterns and a fixed seed of 42.
2. Open Music to set the key, chords, creativity, bass and chorus behavior. Enter a progression to guide the backing. Check Sounds before generating.
3. In Hook First set the number of themes, generate them and audition the list. Select one, then choose Build Song. To compare complete arrangements choose Full Songs and increase Songs. You can listen as later candidates finish.
4. Choose the length in patterns or use the time control. The actual duration depends on row timing and arrangement. The limit is 100 patterns. For longer songs choose recurring themes or fresh phrases.
5. High can take longer because it retries weak phrases. Save the seed and settings, then export the MOD to preserve the exact result. Changes to models and software can change a future render.
6. Compare the versions in Listen A/B. Check reports measurements from rendered audio. Listen for clipped notes and gaps. Save MOD to export, or use the selected song in the editor.

## From a recording

Select Cover. Use Get MERT and Get SheetSage2 and load both Q8_0 files. For High also use Get HTDemucs and load htdemucs.onnx. Standard uses the first two files. Load Audio opens a local recording. Select Excerpt for a quick test or Full Song for the complete arrangement. Analyze extracts notes and chords. Generate can also run the analysis.

- **Faithful** puts the vocal melody first. Instrumental answers can use gaps or a spare channel. Set Drums to Off for passages where the analysis invents percussion. Precise uses EDx for small timing delays.
- **Sounds** can use isolated lead, bass and drum sounds where available. Select TR0 only to use the bank throughout. Exported modules can contain audio from your recording.
- **YuE2 Arrange** requires YuE2. Use a fixed seed for a single take. Multiple versions use random seeds and appear in the Cover section of Seed Bank. Max compares three candidates per phrase. Use Creativity and Lead to control variation.
- **Channels** compares fixed Classic allocation with Dynamic in High and Max. Choose Channels as the A/B part and use Next change to hear affected phrases. Use A/B POS to compare with the recording.
- **Use** replaces the current song and samples after confirmation. Save your originals first.

## Improve an existing MOD

Load the module, open Composer and select Polish from Sounds. Start with one position. Check and lock the suggested instrument roles, then choose Light, Balanced or Creative. Compare A Original and B Improved with the same starting position. Try Groove, Bass line, Expression, Energy and Ending separately before applying a full treatment. Expand the range after checking the result. AI Polish uses the model even when the original song was written by hand.

## Working with patterns

Choose Load ABC to work with your own score. To use YuE2, choose Get model (about 3.81 GB), then Load model. Song creates a new order. Continue appends material after the last pattern. Variation and Rebuild CH use the current position and Source CH. Protect any channels you want to keep. Style chooses TR0 instruments and rhythms. Explicit slots override the bank. Retry if a phrase is incomplete. Audition the result before applying it.

In Cover, choose Lead → Original to lock the transcribed melody or YuE2 to let it vary. Leave the seed empty for a random version or select Random to see it first. Set Versions to 2–100 to create a queue of full takes. Select POS in the Cover bank to hear a section. Listen A/B loops a short comparison. Use seed recalls the settings.

## Generate SMP

**Powered by Stability AI**. Read the [Foundation terms](Foundation-LICENSE.md), [Community License](Stability-Community-License.txt) and [notice](NOTICE.txt) before use.

Choose Edit Op. → Page 2 → Generate SMP → Download model. The first download retrieves about 2.71 GB from Hugging Face. Reserve at least 2.88 GB of local storage plus working space. Resume interrupted downloads from the same browser profile. Local package can open an existing compatible manifest folder. Preview the sound and choose an empty sample slot before committing. Delete model removes the installed package.

Keep downloaded models on the device. Reinstalling the PWA on a different origin does not move downloads or Seed Bank. Check the linked model licenses and creator terms in Help before sharing outputs.
