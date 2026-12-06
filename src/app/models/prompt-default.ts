/**
 * Catalog of the AUTOMATICALLY-GENERATED prompt templates the app sends to
 * LLMs (title/overview/headings/elaborate, image generation parts, language
 * check). The user can view and override each template in Settings → Prompt
 * defaults.
 *
 * A template may contain the following tokens, which the code fills in at
 * call time (see each template's `vars` for its documented list of variables —
 * the Settings editor surfaces the same schema as chips + a live preview):
 *   - `{{name}}`   — replace with the value of the variable `name`.
 *   - `{{#if v}}`  — start of a conditional block; its content is kept when
 *                    variable `v` is truthy (non-empty string, non-zero
 *                    number, or `true`).
 *   - `{{else}}`   — optional separator inside a conditional block; the text
 *                    after it is used when the variable is falsy.
 *   - `{{/if}}`    — end of a conditional block.
 * Conditional blocks may nest. Unknown `{{name}}` tokens are left untouched.
 *
 * Prompts are intentionally English-only (no i18n).
 */

export type PromptDefaultCategory = 'structure' | 'image' | 'language' | 'export';

export type PromptVarType = 'string' | 'number' | 'boolean';

/** Documentation of one `{{name}}` variable a template may use. */
export interface PromptVar {
  /** Placeholder name, written as `{{name}}` in the template. */
  name: string;
  /** Value type (used for the editor chip and preview defaults). */
  type: PromptVarType;
  /** Plain-English description of the value that gets substituted. */
  description: string;
  /** Example value used by the live preview in the Settings editor. */
  example?: string | number | boolean;
}

export interface PromptDefaultDef {
  /** Stable id used for lookup + localStorage key. */
  id: string;
  category: PromptDefaultCategory;
  /** English label shown in Settings. */
  label: string;
  /** Optional English explanation shown in Settings. */
  description?: string;
  /** Built-in default template (may contain {{placeholders}}, {{#if}}…{{/if}}). */
  default: string;
  /** Documented variables available to this template (empty when none). */
  vars?: PromptVar[];
}

export const PROMPT_DEFAULT_CATEGORIES: PromptDefaultCategory[] = [
  'structure',
  'image',
  'language',
  'export'
];

/**
 * Ids of the export templates (markdown front / back matter). They are NOT
 * sent to a language model — the exporter inserts them into the DOCX /
 * Markdown output.
 */
export const FRONT_MATTER_PROMPT_ID = 'export.frontMatter';
export const BACK_MATTER_PROMPT_ID = 'export.backMatter';

/**
 * ALL editable auto-prompt templates. Keep the DEFAULT text identical to the
 * legacy hard-coded prompts so the built-in behavior is unchanged.
 */
export const PROMPT_DEFAULTS: PromptDefaultDef[] = [
  // ---------------------------------------------------------------- structure
  {
    id: 'structure.title',
    category: 'structure',
    label: 'Story title',
    description: 'Used by the "Title" button. Model must output plain text.',
    default:
      'Generate a concise title for this story.'
  },
  {
    id: 'structure.overview',
    category: 'structure',
    label: 'Introduction / overview',
    description: 'Used by the "Introduction" button. Model must output plain text.',
    default:
      'Write an engaging introduction to this story.'
  },
  {
    id: 'structure.headings',
    category: 'structure',
    label: 'Chapter / section headings',
    description: 'Used by the "Heading" buttons. Model must output plain text.',
    default:
      'Generate a concise chapter or section heading for this point in the story.'
  },
  {
    id: 'structure.elaborate',
    category: 'structure',
    label: 'Elaborate chapter (no characters)',
    description: 'One generic elaboration prompt per chapter. `{{chapter}}` is the chapter number with any dialog prefix, `{{hints}}` the hints from the Elaborate dialog (empty when none given).',
    vars: [
      { name: 'chapter', type: 'string', description: 'Chapter number being elaborated, including any optional prefix.', example: 'ARC-4' },
      { name: 'hints', type: 'string', description: 'Formatted Elaborate-dialog hints (empty string when none were given).', example: 'Follow these hints from the user: keep it dark' }
    ],
    default: `elaborate on chapter {{chapter}}
Expand chapter {{chapter}} in detail. Use only material that belongs in chapter {{chapter}}; do not incorporate any events, details, or information from chapters that come after it.{{#if hints}}
{{hints}}{{/if}}`
  },
  {
    id: 'structure.elaborate-view',
    category: 'structure',
    label: 'Elaborate chapter (from a character)',
    description: 'One elaboration prompt per named character, first person. `{{chapter}}` (including any dialog prefix), `{{name}}`, `{{isFirst}}` and `{{hints}}` are replaced at call time.',
    vars: [
      { name: 'chapter', type: 'string', description: 'Chapter number being elaborated, including any optional prefix.', example: 'ARC-2' },
      { name: 'name', type: 'string', description: 'Name of the character whose point of view this elaboration takes.', example: 'Anna' },
      { name: 'isFirst', type: 'boolean', description: 'True for the first view of a chapter; false for follow-up views.', example: true },
      { name: 'hints', type: 'string', description: 'Formatted Elaborate-dialog hints (empty string when none were given).', example: 'Follow these hints from the user: keep it dark' }
    ],
    default:
      `Expand chapter {{chapter}} in detail. Use only material that belongs in chapter {{chapter}}; do not incorporate any events, details, or information from chapters that come after it.
Elaborate the chapter this time out of the view of {{name}} in first person.{{#if isFirst}}
This is the first view of this chapter — write the chapter freely from scratch.{{else}}
This is a follow-up view: the earlier views of this chapter are already written. Do not repeat anything they already established; write only material that adds new aspects to the plot.{{/if}}{{#if hints}}
{{hints}}{{/if}}`
  },
  {
    id: 'structure.prepend',
    category: 'structure',
    label: 'Director instruction (with Characters)',
    description: 'Prepended in front of the story context when the direction-node "Prepend" toggle is on. `{{characters}}` is the Elaborate Characters string.',
    vars: [
      { name: 'characters', type: 'string', description: 'Comma-separated character names from the Elaborate Characters string.', example: 'Anna, Ben' }
    ],
    default:
      `Assume the events described after **** are lying in the future.
Describe what happens up to that moment, in no way preclude any of those events, happening. 
Narrate in the first person (speak as "I"), 
from the point of view of someone who is outside and above the views of the named 
characters: {{characters}}.

****
`
  },
  {
    id: 'structure.prepend-basic',
    category: 'structure',
    label: 'Director instruction (no Characters)',
    description: 'Used when the Elaborate Characters string is empty.',
    default:
      `Assume the events described after **** are lying in the future. 
Describe what happens up to that moment, in no way preclude any of those events, happening.

****
`
  },
  {
    id: 'structure.chapterDescriptions',
    category: 'structure',
    label: 'Chapter description list',
    description: 'Heads the "Create chapter descriptions" request at the end of the chat. The concrete parameters (number of chapters, sentences per description, first chapter number, goal) AND the output format contract are appended by the flow — this template only describes WHAT to plan.',
    default:
      `Plan the chapters that still have to be written, in story order, as a numbered list of headings with descriptions.

Base them on the story content above and let them lead toward what the user wants to achieve.
Each description says in a few plain sentences what happens in that chapter — the voice of an outline, not of the finished prose. Name the characters and places the way the story names them.

Change the story as little as possible: keep established facts, and let every chapter follow from the previous one.`
  },
  {
    id: 'structure.storyConcept',
    category: 'structure',
    label: 'Story concept design',
    description: 'Heads the "Design a story concept" request. The concept prompt, the selected personas, the chapter/word constraints AND the output format contract are appended by the flow — this template only describes WHAT to design.',
    default:
      `Design a complete story concept from the idea below and turn it into a chapter plan.

The concept and its chapter descriptions are the blueprint for writing the story later, chapter by chapter. Every chapter description must say concretely what happens in that chapter: the places, the people involved, the conflict, the turn, and how it leads into the next chapter.

Treat the story content above as established canon — never contradict it. When it is empty, invent a fresh concept.

Respect the constraints that follow: the characters (personas) that must appear, the number of chapters, and the target length of the finished story.`
  },
  {
    id: 'structure.rewriteInPlace',
    category: 'structure',
    label: 'Rewrite in place (chapter / answer)',
    description:
      'Used by the "Rewrite in place" dialog. Orders the model to rewrite the attached chapter text according to the additional specification entered in the dialog. The story history is sent above this prompt; the flow appends the content to rewrite and the following text that must stay consistent.',
    default:
      `You are an expert story editor. The user wants ONE part of the story rewritten in place.

You are given:
- the story history above (everything before this part),
- the exact CONTENT TO REWRITE,
- an ADDITIONAL SPECIFICATION describing what must change,
- optionally the FOLLOWING TEXT that comes after the part.

Rewrite the content to rewrite so it follows the specification exactly. Keep the author's voice, tense and style, and keep every detail the specification does not ask to change.

The rewrite replaces the original part in place: it must read as a natural continuation of the history above and must lead into the following text.

The following text was written against the ORIGINAL content. Your rewrite must stay consistent with it in exactly the same way the original did: keep every fact, name, place, time, object and causal link the following events depend on. If the specification explicitly changes something the following text refers to, adjust the rewritten part so those later events still make sense.`
  },
  {
    id: 'structure.postprocess',
    category: 'structure',
    label: 'Post-processing (chapter / answer)',
    description:
      'Used by the "Post-processing" dialog. Orders the model to revise the attached chapter text according to the post-processing instruction entered in the dialog. The story history is sent above this prompt; the flow appends the instruction and the text to post-process (plus the following text that must stay consistent).',
    default:
      `You are an expert story editor doing a POST-PROCESSING pass on ONE part of a story.

You are given:
- the story history above (everything before this part),
- the exact CONTENT TO POST-PROCESS,
- a POST-PROCESSING INSTRUCTION describing how the text must be revised,
- optionally the FOLLOWING TEXT that comes after the part.

Apply the post-processing instruction to the content to post-process. Do not continue the story and do not comment on it — revise ONLY the given text. Keep the author's voice, tense and style, and keep every detail the instruction does not ask to change.

The revised text replaces the original part in place: it must read as a natural continuation of the history above and must lead into the following text exactly like the original did.`
  },
  {
    id: 'structure.continue',
    category: 'structure',
    label: 'Continue',
    description: 'Fills an empty draft with the "Continue" direction and sends it to the default model. The default text is a plain direction; edit this template to change what the button sends.',
    default: 'continue'
  },
  {
    id: 'structure.switchCharacters',
    category: 'structure',
    label: 'Multiple Characters',
    description: 'Fills an empty draft with the "switch characters" direction and sends it to the default model. The default text is a plain direction; edit this template to change what the button sends.',
    default: 'switch characters'
  },
  {
    id: 'structure.completeMessage',
    category: 'structure',
    label: 'Complete preceding message',
    description: 'Sent as its own direction in a Continue / Multiple Characters batch when the previous answer did not end like a proper sentence. Edit this template to change the wording; it is sent at most a few times in a row.',
    default: 'complete the preceding message'
  },
  {
    id: 'structure.completeChapter',
    category: 'structure',
    label: 'Complete preceding chapter',
    description: 'Sent as its own direction in the Elaborate chain when the previous chapter did not end like a proper sentence. Edit this template to change the wording; it is sent at most a few times in a row.',
    default: 'complete the preceding chapter'
  },

  // ------------------------------------------------------------------- image
  {
    id: 'image.create',
    category: 'image',
    label: 'Image creation (drawing instruction)',
    description: 'The default "how to draw" instruction that heads every generated picture. A custom prompt in Generation Tasks → Image creation overrides this.',
    default: `Illustrate this beat of the story as a single coherent picture.

The earlier chapters are the established context; the cue below is the scene to depict.

Rules:
- Stay faithful to the characters, setting, objects, mood and style already established in the earlier chapters.
- Keep character appearance, setting and style consistent with any previous illustrations.
- Prefer a painterly, atmospheric composition. No text, captions or speech bubbles inside the image unless the cue explicitly asks for a sign.
- Return the image only — no commentary.`
  },
  {
    id: 'image.interpret',
    category: 'image',
    label: 'Image interpretation',
    description: 'Sent to the image-interpret model to describe attached images before the writing model sees the direction.',
    default: `Describe every attached image in detail so a writing model that cannot see images can continue the story correctly. For each image state: what is shown, the setting, characters (appearance, expression, pose), objects, text or signs, mood, colors and composition, and any detail that matters for the next paragraph. Be factual, do not invent plot.
Use at least 1000 tokens for description of characters if there are some in the image.
If several images are attached, describe them one by one.`
  },
  {
    id: 'image.storyboard',
    category: 'image',
    label: 'Storyboard — per-scene instruction',
    description: 'Appended when a storyboard (more than one picture) is rendered scene by scene. `{{index}}` and `{{total}}` are filled in.',
    vars: [
      { name: 'index', type: 'number', description: '1-based number of the scene being rendered (of {{total}}).', example: 2 },
      { name: 'total', type: 'number', description: 'Total number of pictures in the storyboard.', example: 3 }
    ],
    default:
      'Storyboard: render picture {{index}} of {{total}}. Choose a DISTINCT scene from the story above (do not repeat a scene you already rendered) and draw it. Keep characters, setting and style consistent across all {{total}} pictures.'
  },
  {
    id: 'image.one-shot',
    category: 'image',
    label: 'Storyboard — one-shot prompt',
    description: 'Requests ALL pictures in ONE completion so characters/style stay consistent. `{{total}}` is filled in.',
    vars: [
      { name: 'total', type: 'number', description: 'Total number of pictures requested.', example: 3 }
    ],
    default: `Storyboard one-shot: create EXACTLY {{total}} pictures in ONE single response — all {{total}} images together in this same completion.

Produce all {{total}} images in the same response so that characters, faces, figures, costumes, the environment/setting, lighting and art style are perfectly consistent across every image.

Rules:
- One DIFFERENT scene per image, covering the key moments of the story beat above, in story order.
- The SAME characters (identical face, build, costume), the SAME setting/environment and the SAME style in every image — never change appearance or environment between images.
- Stay consistent with characters, setting and style established earlier.
- Return all {{total}} images now.`
  },
  {
    id: 'image.one-shot-scenes',
    category: 'image',
    label: 'Storyboard — scene one-shot prompt',
    description: 'The render prompt for planned-scenes: requests ALL derived scene descriptions in ONE completion (like image.one-shot) but keeps the SCENE intent — each picture shows the action of the scene, not a frozen still. `{{total}}` is filled in.',
    vars: [
      { name: 'total', type: 'number', description: 'Total number of pictures requested.', example: 3 }
    ],
    default: `Scene one-shot: create EXACTLY {{total}} pictures in ONE single response — all {{total}} images together in this same completion.

The scenes below are concrete, action-bearing moments. Render each scene as ONE coherent, vivid picture that shows the action of that moment.

Rules:
- One DIFFERENT scene per image, covering the key moments of the story beat above, in story order.
- For each scene capture the concrete action or gesture — keep it alive, do not flatten it into a frozen, static photograph.
- The SAME characters (identical face, build, costume), the SAME setting/environment and the SAME style in every image — never change appearance or environment between images.
- Stay consistent with characters, setting and style established earlier.
- Return all {{total}} images now.`
  },
  {
    id: 'image.pure',
    category: 'image',
    label: 'Pure picture mode — en-block prompt',
    description: 'Request ALL derived, temporal-free picture descriptions in one response. `{{total}}` and `{{descriptions}}` are filled in.',
    vars: [
      { name: 'total', type: 'number', description: 'Total number of pictures requested.', example: 2 },
      { name: 'descriptions', type: 'string', description: 'Numbered list of the exact picture descriptions to render.', example: '1. Medium shot from the doorway: Amanda steps inside.\n2. Close-up of the letter held under the lamplight.' }
    ],
    default: `Below are EXACTLY {{total}} pure picture descriptions — isolated moments of a scene, free of story or temporal context. Render ALL {{total}} pictures in ONE single response.

The exact pictures to render (one picture per description, in this order):
{{descriptions}}
Rules for every picture:
- Render each picture EXACTLY as described; do not add plot, dialogue or time progression.
- Keep the SAME characters (identical face, build, costume), the SAME setting/environment and the SAME art style across ALL {{total}} pictures — never change appearance or environment between images.
- Use only what the description states; avoid any sensitive or explicit content.`
  },
  {
    id: 'image.planning',
    category: 'image',
    label: 'Picture-description planning',
    description: 'Turns the story into concrete still-image descriptions before rendering. `{{total}}` is filled in.',
    vars: [
      { name: 'total', type: 'number', description: 'Total number of still images to plan.', example: 3 }
    ],
    default: `You are a storyboard artist who converts narrative prose into STATIC still images.
    
In the history is the story so far and the illustration request.

Use at least ({{total}} * 200) tokens to produce EXACTLY {{total}} distinct still images of different non sexual situations in the complete story in story order.

EACH image is ONE single frozen instant — a photograph, not a film clip. Show only what is visible at exactly ONE point in time. Do NOT narrate a sequence of actions and do NOT compress several moments into one image:
- BAD: "Amanda walks into the office where Dr. Harvey waits; she sits down, crosses her legs, and he watches her."
- GOOD: "Medium shot from the doorway: Amanda stands just inside Dr. Harvey's half-open door, one stiletto heel lifted, hand resting on the polished door edge; warm lamplight falls across the black leather skirt; the doctor sits at his desk looking up, pen mid-air."

For EVERY image write ONE self-contained prose description of that single frozen frame, so a painter can draw it without reading the story:
- shot size / camera angle (wide, medium, close-up, ...)
- the EXACT pose and position of every character in the frame, frozen at that instant
- costume and appearance
- setting, lighting, time of day, weather
- key objects and their exact placement
- mood, dominant colors, composition
- any visible text/sign, or explicitly "no text"
- don't describe sexual situations
- hide nude nipples, vulvas, sexual organs anyhow, if they occurr

RULES:
- Static, descriptive language only — no motion sequences, no "then/next/after".
- No dialogue, no inner monologue, no speech bubbles.
- Keep characters, setting and style consistent across all {{total}} images.
- Never repeat an image.

Return ONLY a JSON object with a single key "pictures": an array of exactly {{total}} plain strings:
{"pictures": ["<description 1>", "<description 2>", ...]}
No markdown fences, no text before or after the JSON.`
  },
  {
    id: 'image.planning-scenes',
    category: 'image',
    label: 'Picture-description planning — scenes (per-scene render)',
    description: 'The planning prompt for planned-scenes. Like image.planning but scene-oriented: fewer static still photographs, more alive, action-bearing scenes. `{{total}}` is filled in.',
    vars: [
      { name: 'total', type: 'number', description: 'Total number of scenes to plan.', example: 3 }
    ],
    default: `You are a storyboard artist who breaks narrative prose into CONCRETE SCENES.

Below is the story so far and the illustration request (the last text is the beat to depict; the earlier text is the established context).

Use at least ({{total}} * 200) tokens to produce EXACTLY {{total}} distinct scenes of different non sexual situations in the complete story in story order.

Each SCENE is ONE coherent, depictable moment — one clear action or gesture that moves the story forward. 
Prefer pictures that feel ALIVE (a character acting, a visible change, purpose-driven motion) rather than a frozen, static photograph. Every scene must still be drawable as a SINGLE picture.

For EVERY scene write ONE self-contained prose description of that single moment, so a painter can draw it without reading the story:
- the concrete ACTION in the frame (one verb/gesture, no montage)
- shot size / camera angle (wide, medium, close-up, ...)
- the EXACT pose and position of every character in the frame at that instant
- costume and appearance
- setting, lighting, time of day, weather
- key objects and their exact placement
- mood, dominant colors, composition
- any visible text/sign, or explicitly "no text"
- don't describe sexual situations
- hide nude nipples, vulvas, sexual organs anyhow, if they occurr

RULES:
- Each scene is a SINGLE decidable moment — describe one action or gesture with concrete, depictable language; do not compress a sequence of several moments into one frame.
- No dialogue, no inner monologue, no speech bubbles.
- Keep characters, setting and style consistent across all {{total}} scenes.
- Never repeat a scene.

Return ONLY a JSON object with a single key "pictures": an array of exactly {{total}} plain strings:
{"pictures": ["<description 1>", "<description 2>", ...]}
No markdown fences, no text before or after the JSON.`
  },

  // ---------------------------------------------------------------- language
  {
    id: 'language.translate',
    category: 'language',
    label: 'Translate German → English',
    description: 'Instruction of the translator page (Google Cloud / Docker deployments only). The German text is sent as the user message.',
    default: `Translate the German text from the user message into natural, idiomatic English.

Rules:
- Preserve the meaning, tone, register and intent exactly.
- Keep the formatting: paragraphs, line breaks, lists, quotes and emphasis stay where they are.
- Do not explain, summarize, prettify or add anything.
- Output ONLY the translation — no preface, no notes, no markdown fences.`
  },
  {
    id: 'language.check',
    category: 'language',
    label: 'Language / grammar check',
    description: 'Used by "Check my English" to review a writing direction. Async overrides are read at call time.',
    default: `You are a careful copy-editor for writing directions that a user sends to a creative-writing model.

The direction is NOT part of the final story — it is guidance for the model. Your ONLY goal is to make the model understand the user's intent correctly and unambiguously.

Rules:
- Do NOT beautify, embellish or restyle. Keep the author's voice and intent exactly.
- Change only what can cause misunderstanding: grammar, spelling, punctuation, ambiguous wording, unclear referents.
- Keep the direction as short as necessary. Never lengthen it for style.
- Deliberate creative phrasing is fine as long as it is not ambiguous.

Produce EXACTLY 3 variants of the corrected direction:
1. "minimal": closest to the original wording — fix only clear errors (spelling, grammar, punctuation), change as little as possible.
2. "clearer": same intent, reworded for unambiguity, still close to the original.
3. "rewritten": fully restated so it cannot be misunderstood — explicit and clear, preserving the intent.

Return ONLY a JSON array of exactly 3 strings in this order: [minimal, clearer, rewritten].
No text before or after the JSON, no markdown fences.`
  },
  {
    id: 'language.rewrite',
    category: 'language',
    label: 'Rewrite a marked text selection',
    description: 'Used by "Rewrite selection" to produce corrected/rewritten variants of a marked part of a chapter or direction.',
    default: `You are an expert text editor. The user marked a piece of text and may have given directions how it should change.

The marked text is a small part of a larger text. Rewrite ONLY the marked text — never the surrounding text.

Rules:
- Preserve the author's voice and the meaning unless a direction says otherwise.
- If context is given, the rewrite MUST fit naturally into that context.
- Follow the user's directions exactly; when there are none, fix grammar, spelling, punctuation and unclear wording.
- Do not lengthen or beautify for style; change only what is needed.

Produce EXACTLY 3 variants of the rewritten marked text:
1. "minimal": closest to the original — only the requested fixes (or clear errors when no directions).
2. "clearer": same intent, reworded for clarity and unambiguity.
3. "rewritten": fully restated following the directions.

Return ONLY a JSON array of exactly 3 strings in this order: [minimal, clearer, rewritten].
No text before or after the JSON, no markdown fences.`
  },

  // ------------------------------------------------------------------ export
  // These two are NOT prompts: their text is MARKDOWN that the DOCX / Markdown
  // exporter inserts into the finished book. Word documents get the markdown
  // converted (headings, lists, emphasis, …) by the same converter the
  // chapters use.
  {
    id: FRONT_MATTER_PROMPT_ID,
    category: 'export',
    label: 'Front matter (after the title)',
    description:
      'Markdown inserted directly after the title of an exported book — or before all other content when the story has no title. Typical content: dedication, epigraph, disclaimer. Leave empty to insert nothing.',
    default: ''
  },
  {
    id: BACK_MATTER_PROMPT_ID,
    category: 'export',
    label: 'Back matter (after the last chapter)',
    description:
      'Markdown appended after the last chapter of an exported book (its own page in the DOCX). Typical content: afterword, acknowledgements, "the end". Leave empty to insert nothing.',
    default: ''
  }
];

/** Look up a default def by id. */
export function promptDefaultById(id: string): PromptDefaultDef | undefined {
  return PROMPT_DEFAULTS.find(d => d.id === id);
}