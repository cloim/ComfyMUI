// The model families the model library sorts files into. `match` recognizes a family's
// models by file name, `clipType` its text encoder in saved images, and `folder` is its
// folder under diffusion_models. Generation runs ComfyUI workflows, so these only classify.
export const families = [
  {
    id: 'flux',
    label: 'Flux1.d',
    folder: 'Flux1.D',
    clipType: 'flux',
    video: false,
    match: /flux/i,
    priority: 5,
  },
  {
    id: 'krea2',
    label: 'krea2',
    folder: 'Krea2',
    clipType: 'krea2',
    video: false,
    match: /krea[ ._-]?2/i,
    priority: 1,
  },
  {
    id: 'moss',
    label: 'moss',
    folder: 'MOSS',
    clipType: 'moss_image',
    video: false,
    match: /moss/i,
    priority: 2,
  },
  {
    id: 'qwen21',
    label: 'qwen 2.1',
    folder: 'Qwen 2.1',
    clipType: 'qwen_image',
    video: false,
    match: /qwen[_ .-]?(?:image[_ .-]?)?2[._-]?1/i,
    priority: 3,
  },
  {
    id: 'ltx2',
    label: 'LTX 2.5',
    folder: 'LTX 2.5',
    clipType: 'ltxv',
    video: true,
    match: /ltx[ ._-]?2|redgraft/i,
    priority: 0,
  },
  {
    id: 'minimax_h3',
    label: 'MiniMax H3',
    folder: 'MiniMax H3',
    clipType: 'minimax',
    video: true,
    match: /^(?!.*minimax[ ._-]?h3[ ._\/-]?image).*minimax[ ._-]?h3/i,
    priority: 0,
  },
] as const;
export type ModelFamily = (typeof families)[number]['id'];
