import { SaxesParser, type SaxesTagNS } from "saxes";
import { BANNER_LIMIT } from "./branding-limits.js";
import { Fault } from "./store.js";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XMLNS_NAMESPACE = "http://www.w3.org/2000/xmlns/";
const words = (value: string) => new Set(value.split(" "));
const ELEMENTS = words(
  "svg defs g path rect circle ellipse line polyline polygon text tspan linearGradient radialGradient stop",
);
const GLOBAL_ATTRIBUTES = words(
  "id transform fill fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity fill-opacity stroke-opacity shape-rendering",
);
const attrs = (extra: string) =>
  new Set([...GLOBAL_ATTRIBUTES, ...extra.split(" ").filter(Boolean)]);
const ATTRIBUTES: Record<string, Set<string>> = {
  svg: words(
    "xmlns viewBox width height version preserveAspectRatio role aria-label shape-rendering",
  ),
  defs: new Set(),
  g: GLOBAL_ATTRIBUTES,
  path: attrs("d"),
  rect: attrs("x y width height rx ry"),
  circle: attrs("cx cy r"),
  ellipse: attrs("cx cy rx ry"),
  line: attrs("x1 y1 x2 y2"),
  polyline: attrs("points"),
  polygon: attrs("points"),
  text: attrs(
    "x y dx dy text-anchor font-family font-size font-weight letter-spacing",
  ),
  tspan: attrs(
    "x y dx dy text-anchor font-family font-size font-weight letter-spacing",
  ),
  linearGradient: words(
    "id x1 y1 x2 y2 gradientUnits gradientTransform spreadMethod",
  ),
  radialGradient: words(
    "id cx cy r fx fy gradientUnits gradientTransform spreadMethod",
  ),
  stop: words("offset stop-color stop-opacity"),
};
const NUMERIC_ATTRIBUTES = words(
  "x y width height rx ry cx cy r x1 y1 x2 y2 dx dy stroke-width stroke-miterlimit stroke-dashoffset font-size letter-spacing",
);

function invalid(message: string): never {
  throw new Fault(400, message);
}

function decodeUtf8(bytes: Uint8Array, limit: number, label: string) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > limit)
    invalid(`${label} exceeds the ${limit}-byte limit`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    invalid(`${label} must be valid UTF-8`);
  }
}

function finiteNumber(value: string) {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value))
    return false;
  return Number.isFinite(Number(value));
}

function numberList(value: string) {
  const items = value.trim().split(/[\s,]+/);
  return items.length > 0 && items.every(finiteNumber);
}

function validateTransform(value: string) {
  const expression =
    /(?:matrix|translate|scale|rotate|skewX|skewY)\s*\(([^()]*)\)/gy;
  let offset = 0;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(value)) !== null) {
    if (match.index !== offset || !numberList(match[1]!)) return false;
    offset = expression.lastIndex;
    while (/\s/.test(value[offset] ?? "")) offset++;
    expression.lastIndex = offset;
  }
  return offset === value.length && offset > 0;
}

const paint = (value: string) =>
  /^url\(#([A-Za-z_][A-Za-z0-9_.:-]{0,127})\)$/.test(value) ||
  /^(?:none|currentColor|transparent|#[0-9a-fA-F]{3,8}|[A-Za-z]{1,24})$/.test(
    value,
  );
const opacity = (value: string) =>
  finiteNumber(value) && Number(value) >= 0 && Number(value) <= 1;
const ATTRIBUTE_VALIDATORS: Record<string, (value: string) => boolean> = {
  xmlns: (value) => value === "http://www.w3.org/2000/svg",
  id: (value) => /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(value),
  viewBox: (value) =>
    numberList(value) && value.trim().split(/[\s,]+/).length === 4,
  ...Object.fromEntries(
    [...NUMERIC_ATTRIBUTES].map((name) => [name, finiteNumber]),
  ),
  points: numberList,
  d: (value) => /^[MmZzLlHhVvCcSsQqTtAa0-9eE+.,\-\s]*$/.test(value),
  transform: validateTransform,
  gradientTransform: validateTransform,
  fill: paint,
  stroke: paint,
  "stop-color": paint,
  opacity,
  "fill-opacity": opacity,
  "stroke-opacity": opacity,
  "stop-opacity": opacity,
  "stroke-linecap": (value) => /^(?:butt|round|square)$/.test(value),
  "stroke-linejoin": (value) => /^(?:miter|round|bevel)$/.test(value),
  "fill-rule": (value) => /^(?:nonzero|evenodd)$/.test(value),
  "stroke-dasharray": (value) => value === "none" || numberList(value),
  "shape-rendering": (value) =>
    /^(?:auto|optimizeSpeed|crispEdges|geometricPrecision)$/.test(value),
  "font-family": (value) =>
    /^(?:serif|sans-serif|monospace|system-ui|Arial|Georgia|Verdana|Tahoma)$/i.test(
      value,
    ),
  "font-weight": (value) => /^(?:normal|bold|[1-9]00)$/.test(value),
  "text-anchor": (value) => /^(?:start|middle|end)$/.test(value),
  gradientUnits: (value) =>
    /^(?:objectBoundingBox|userSpaceOnUse)$/.test(value),
  spreadMethod: (value) => /^(?:pad|reflect|repeat)$/.test(value),
  offset: (value) =>
    (finiteNumber(value) && Number(value) >= 0 && Number(value) <= 1) ||
    (/^(?:\d+(?:\.\d*)?|\.\d+)%$/.test(value) &&
      Number(value.slice(0, -1)) <= 100),
  version: (value) => value === "1.1",
  preserveAspectRatio: (value) =>
    /^(?:none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: meet| slice)?)$/.test(value),
  role: (value) => value === "img",
  "aria-label": (value) => !/[\u0000-\u001f\u007f]/.test(value),
};

function validateSvgAttribute(name: string, value: string) {
  return value.length <= 32_768 && Boolean(ATTRIBUTE_VALIDATORS[name]?.(value));
}

interface SvgState {
  failed: boolean;
  rootCount: number;
  viewBox?: string;
  stack: string[];
  ids: Set<string>;
  gradients: Set<string>;
  paintReferences: string[];
}

function invalidParent(
  name: string,
  parent: string | undefined,
  depth: number,
) {
  return (
    (name === "svg" && depth > 0) ||
    (name === "tspan" && parent !== "text" && parent !== "tspan") ||
    (name === "stop" &&
      parent !== "linearGradient" &&
      parent !== "radialGradient")
  );
}

function collectSvgAttributes(
  name: string,
  attributes: Record<string, string>,
  state: SvgState,
) {
  for (const [attribute, value] of Object.entries(attributes)) {
    if (
      !ATTRIBUTES[name]!.has(attribute) ||
      !validateSvgAttribute(attribute, value)
    ) {
      state.failed = true;
      continue;
    }
    if (attribute === "id") {
      if (state.ids.has(value)) state.failed = true;
      state.ids.add(value);
      if (name === "linearGradient" || name === "radialGradient")
        state.gradients.add(value);
    }
    const reference = /^url\(#([A-Za-z_][A-Za-z0-9_.:-]{0,127})\)$/.exec(value);
    if (reference) state.paintReferences.push(reference[1]!);
    if (name === "svg" && attribute === "viewBox") state.viewBox = value;
  }
  if (name === "svg" && attributes.xmlns !== "http://www.w3.org/2000/svg")
    state.failed = true;
}

function namespaceAttributes(tag: SaxesTagNS, state: SvgState) {
  const attributes: Record<string, string> = {};
  for (const [name, attribute] of Object.entries(tag.attributes)) {
    if (name === "xmlns" && tag.local === "svg" && tag.prefix === "") {
      if (
        attribute.prefix !== "" ||
        attribute.local !== "xmlns" ||
        attribute.uri !== XMLNS_NAMESPACE ||
        attribute.value !== SVG_NAMESPACE
      )
        state.failed = true;
      else attributes.xmlns = attribute.value;
      continue;
    }
    if (
      attribute.prefix !== "" ||
      attribute.uri !== "" ||
      attribute.name !== name ||
      attribute.local !== name
    ) {
      state.failed = true;
      continue;
    }
    attributes[name] = attribute.value;
  }
  return attributes;
}

function openSvgTag(
  name: string,
  attributes: Record<string, string>,
  state: SvgState,
) {
  if (!ELEMENTS.has(name)) return false;
  const { stack } = state;
  if (stack.length === 0 && (++state.rootCount !== 1 || name !== "svg"))
    state.failed = true;
  if (invalidParent(name, stack.at(-1), stack.length)) state.failed = true;
  collectSvgAttributes(name, attributes, state);
  stack.push(name);
  return true;
}

export function validateBannerBytes(bytes: Uint8Array): void {
  const source = decodeUtf8(bytes, BANNER_LIMIT, "Banner");
  const state: SvgState = {
    failed: false,
    rootCount: 0,
    stack: [],
    ids: new Set(),
    gradients: new Set(),
    paintReferences: [],
  };
  const parser = new SaxesParser({ xmlns: true });
  parser.on("error", () => (state.failed = true));
  parser.on("doctype", () => (state.failed = true));
  parser.on("processinginstruction", () => (state.failed = true));
  parser.on("opentag", (rawTag) => {
    const tag = rawTag as SaxesTagNS;
    if (
      tag.prefix !== "" ||
      tag.name !== tag.local ||
      tag.uri !== SVG_NAMESPACE ||
      !openSvgTag(tag.local, namespaceAttributes(tag, state), state)
    )
      state.failed = true;
  });
  parser.on("closetag", () => {
    if (!state.stack.length) state.failed = true;
    else state.stack.pop();
  });
  const checkText = (text: string) => {
    if (
      text.trim() &&
      !state.stack.some((element) => element === "text" || element === "tspan")
    )
      state.failed = true;
  };
  parser.on("text", checkText);
  parser.on("cdata", checkText);
  try {
    parser.write(source).close();
  } catch {
    state.failed = true;
  }
  const box = state.viewBox
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (
    state.failed ||
    state.rootCount !== 1 ||
    state.stack.length !== 0 ||
    !box ||
    box.length !== 4 ||
    !box.every(Number.isFinite) ||
    box[2]! <= 0 ||
    box[3]! <= 0 ||
    state.paintReferences.some((id) => !state.gradients.has(id))
  )
    invalid("Banner must be well-formed SVG in the supported static subset");
}

