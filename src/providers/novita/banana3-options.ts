const backgrounds = ['auto', 'transparent', 'opaque'];
const formats = ['auto', 'png', 'jpeg'];
const levels = ['auto', 'minimal', 'medium', 'high'];

export const banana3Defaults = {
  background: 'auto', thinkingLevel: 'auto', googleSearch: false, layerDecomposition: false, outputFormat: 'auto',
};

function select(title: string, choices: string[]) {
  return { type: 'string', title, 'x-component': 'Select', 'x-decorator': 'FormItem', default: 'auto',
    enum: choices.map(value => ({ label: value, value })) };
}

export const banana3Properties = {
  background: select('Background', backgrounds),
  thinkingLevel: select('Thinking level', levels),
  googleSearch: { type: 'boolean', title: 'Google Search', 'x-component': 'Switch', default: false },
  layerDecomposition: { type: 'boolean', title: 'Separate PNG layers', 'x-component': 'Switch', default: false },
  outputFormat: select('Output format', formats),
};

function choice(value: unknown, choices: string[], key: string) {
  const selected = String(value ?? 'auto').toLowerCase();
  if (!choices.includes(selected)) throw new Error(`${key} must be one of ${choices.join(', ')}`);
  return selected;
}

export function applyBanana3Options(
  payload: Record<string, any>, body: Record<string, any>,
): boolean {
  const config = body.generationConfig;
  const background = choice(payload.background, backgrounds, 'background');
  const level = choice(payload.thinkingLevel, levels, 'thinkingLevel');
  const format = choice(payload.outputFormat, formats, 'outputFormat');
  const layers = payload.layerDecomposition === true;
  const parts: Record<string, any>[] = body.contents[0].parts;
  const images = parts.filter(part => part.inlineData);
  if (layers && images.length !== 1) throw new Error('图层分离需要一张原图，不能同时使用其他参考图');
  if (layers && background !== 'auto') throw new Error('图层分离请使用 auto 背景，以保留底图和透明前景');
  if ((layers || background === 'transparent') && format === 'jpeg') throw new Error('透明背景或图层分离需要 PNG，请将 outputFormat 设为 png 或 auto');
  if (layers) {
    const text = parts.find(part => part.text);
    const instruction = 'Decompose the original into 3 to 6 separate full-canvas PNG layers. Return the inpainted background first, then transparent foreground layers at their original coordinates and scale. Return each layer as a separate image, never a grid.';
    if (text) text.text = `${instruction}\n${text.text}`;
    else parts.push({ text: instruction });
  }
  if (background !== 'auto') (config.imageConfig ??= {}).background = background.toUpperCase();
  if (level !== 'auto' || layers) config.thinkingConfig = { thinkingLevel: level === 'auto' ? 'HIGH' : level.toUpperCase() };
  if (payload.googleSearch === true) body.tools = [{ googleSearch: {} }];
  const output = layers || background === 'transparent' ? 'png' : format;
  if (output !== 'auto') config.responseFormat = { image: { mimeType: `IMAGE_${output.toUpperCase()}` } };
  return Boolean(layers || background !== 'auto' || level !== 'auto' || payload.googleSearch || output !== 'auto' || config.imageConfig?.imageSize === '8K');
}
