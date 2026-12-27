// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  bindStyleGlobalState,
  getCompiledStyleProperty,
  getStylePropertyDefault,
  getStylePropertyReference
} from './style-expression';
import type {ResolvedBasemapStyle, ResolvedBasemapStyleLayer} from './style-resolver';

/** A style's `transition`, or a `<property>-transition` paint value: times in milliseconds. */
export type StyleTransitionOptions = {
  /** The time the change takes. */
  duration?: number;
  /** The time before the change starts. */
  delay?: number;
};

/** The transition of a style without a `transition`, as in the style specification. */
export const DEFAULT_STYLE_TRANSITION = {duration: 300, delay: 0} as const;

const TRANSITION_SUFFIX = '-transition';

/**
 * One change of a paint property: from the value that `prior` shows to `value`, between `begin`
 * and `end`. A step without a `prior` shows `value`.
 */
type PaintTransitionStep = {
  /** The paint value the step changes to, as the style gives it. Undefined is the default. */
  value: unknown;
  /** The step that shows the value before the change, or null when the change is complete. */
  prior: PaintTransitionStep | null;
  /** The time the change starts, on the clock of `PaintTransitions`. */
  begin: number;
  /** The time the change is complete. */
  end: number;
  /** The holder of `value` that its compiled form is cached on (see `getCompiledStyleProperty`). */
  holder: {paint: Record<string, unknown>};
  /** A copy of `holder` with a global state bound to it, and the key of that state. */
  bound?: {key: string; holder: {paint: Record<string, unknown>}};
};

/** The global state that `["global-state", ...]` reads, or undefined without one. */
type GlobalState = Readonly<Record<string, unknown>> | undefined;

/**
 * A key of a global state that keeps all its values apart: JSON writes `NaN`, `Infinity` and
 * `-Infinity` as `null`, so a non-finite number is written as a string of its own.
 */
function getGlobalStateKey(globalState: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(globalState, (_key, value) =>
    typeof value === 'number' && !Number.isFinite(value) ? `number:${value}` : value
  );
}

/**
 * The holder to evaluate a step on: with a global state, a copy of the step's holder that reads it
 * (see `bindStyleGlobalState`). The copy is made again only when the state changes, so that its
 * compiled value stays in the cache while the state is the same.
 */
function getStepHolder(step: PaintTransitionStep, globalState: GlobalState): {paint: Record<string, unknown>} {
  if (!globalState) {
    return step.holder;
  }
  const key = getGlobalStateKey(globalState);
  if (step.bound?.key !== key) {
    const holder = {paint: step.holder.paint};
    bindStyleGlobalState(holder, globalState);
    step.bound = {key, holder};
  }
  return step.bound.holder;
}

/** A value that a step shows: the paint value to draw, and its layer-wide evaluation, if it has one. */
type PaintSample = {
  /** The paint value to draw. Undefined is the default. */
  input: unknown;
  /** The value at the zoom, or undefined when the value is per feature or not valid. */
  evaluated: unknown;
};

/** The transitions of the paint of one style layer. */
type LayerTransitions = {
  /** The style layer the transitions go to. */
  target: ResolvedBasemapStyleLayer;
  /** The last step of each paint property that changes. */
  properties: Map<string, PaintTransitionStep>;
};

/**
 * The cubic ease-in-out curve of a transition: slow at the two ends and fast in the middle. It
 * gives 0 at `t <= 0` and 1 at `t >= 1`.
 */
export function easeTransition(t: number): number {
  if (t <= 0) {
    return 0;
  }
  if (t >= 1) {
    return 1;
  }
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/**
 * The duration and delay of a change of `propertyName` in `layer`: the `<property>-transition` of
 * the layer's paint, then the style's `transition`, then `DEFAULT_STYLE_TRANSITION`, field by
 * field. A value that is not a finite number of 0 or more is not used.
 */
export function getPaintTransitionOptions(
  styleTransition: unknown,
  layer: ResolvedBasemapStyleLayer,
  propertyName: string
): Required<StyleTransitionOptions> {
  const options: Required<StyleTransitionOptions> = {...DEFAULT_STYLE_TRANSITION};
  for (const source of [styleTransition, layer.paint?.[`${propertyName}${TRANSITION_SUFFIX}`]]) {
    if (source && typeof source === 'object') {
      for (const key of ['duration', 'delay'] as const) {
        const value = (source as StyleTransitionOptions)[key];
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
          options[key] = value;
        }
      }
    }
  }
  return options;
}

/**
 * Whether a paint property changes over a transition: the style specification marks it with
 * `transition: true`. Other paint properties change at once.
 */
function isTransitionable(propertyName: string): boolean {
  return getStylePropertyReference(propertyName)?.transition === true;
}

/** The value of a step at `zoom`, or undefined when it is per feature or not valid. */
function evaluateStepValue(
  step: PaintTransitionStep,
  propertyName: string,
  zoom: number,
  globalState: GlobalState
): unknown {
  if (step.value === undefined) {
    return getStylePropertyDefault(propertyName);
  }
  const property = getCompiledStyleProperty(getStepHolder(step, globalState), propertyName);
  if (!property || property.isFeatureDependent) {
    return undefined;
  }
  return property.evaluate(zoom) ?? getStylePropertyDefault(propertyName);
}

/** Whether the value of a step is per feature: a change to it is not interpolated. */
function isFeatureDependentStep(
  step: PaintTransitionStep,
  propertyName: string,
  globalState: GlobalState
): boolean {
  return (
    step.value !== undefined &&
    Boolean(getCompiledStyleProperty(getStepHolder(step, globalState), propertyName)?.isFeatureDependent)
  );
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(item => typeof item === 'number');
}

/**
 * The value `t` of the way from `from` to `to`, both evaluated values of `propertyName`, or
 * undefined when they do not interpolate. Numbers and number arrays of the same length interpolate
 * linearly. Colors, `[r, g, b, a]` with RGB in 0-255 and alpha in 0-1, interpolate linearly in RGB
 * with alpha not premultiplied, as MapLibre GL JS interpolates them in its transitions. A
 * cross-faded property, such as `line-dasharray`, does not interpolate: MapLibre GL JS shows its
 * prior value until the end of the transition.
 */
export function interpolatePaintValue(
  propertyName: string,
  from: unknown,
  to: unknown,
  t: number
): unknown {
  const reference = getStylePropertyReference(propertyName);
  if (String(reference?.['property-type']).startsWith('cross-faded')) {
    return undefined;
  }
  const type = reference?.type;
  if (type === 'number' && typeof from === 'number' && typeof to === 'number') {
    return from + (to - from) * t;
  }
  if (
    (type === 'color' || type === 'array') &&
    isNumberArray(from) &&
    isNumberArray(to) &&
    from.length === to.length
  ) {
    return from.map((value, index) => value + (to[index] - value) * t);
  }
  return undefined;
}

/** The paint value of an interpolated value of `propertyName`, as a style gives it. */
function toPaintValue(propertyName: string, value: unknown): unknown {
  if (getStylePropertyReference(propertyName)?.type === 'color') {
    const [r, g, b, a] = value as number[];
    return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${a})`;
  }
  return value;
}

/**
 * What a step shows at `now` and `zoom`, as MapLibre GL JS evaluates a transitioning paint value:
 * the prior value before `begin`, the new value from `end`, and between them the prior value eased
 * to the new value. A change to a per-feature value is complete at once. A change from a value
 * that does not interpolate to the new value, such as a per-feature value or a string, shows the
 * prior value until `end`. A complete step lets go of its prior steps.
 */
function sampleStep(
  step: PaintTransitionStep,
  propertyName: string,
  zoom: number,
  now: number,
  globalState: GlobalState
): PaintSample {
  if (step.prior && (now >= step.end || isFeatureDependentStep(step, propertyName, globalState))) {
    step.prior = null;
  }
  if (!step.prior) {
    return {input: step.value, evaluated: evaluateStepValue(step, propertyName, zoom, globalState)};
  }
  const prior = sampleStep(step.prior, propertyName, zoom, now, globalState);
  if (now < step.begin) {
    return prior;
  }
  const to = evaluateStepValue(step, propertyName, zoom, globalState);
  const t = easeTransition((now - step.begin) / (step.end - step.begin));
  const evaluated = interpolatePaintValue(propertyName, prior.evaluated, to, t);
  return evaluated === undefined
    ? prior
    : {input: toPaintValue(propertyName, evaluated), evaluated};
}

/** A step that shows `value` from the start. */
function createStep(propertyName: string, value: unknown): PaintTransitionStep {
  return {
    value,
    prior: null,
    begin: -Infinity,
    end: -Infinity,
    holder: {paint: value === undefined ? {} : {[propertyName]: value}}
  };
}

/** The names of the paint properties of two layers, without the `-transition` options. */
function getPaintPropertyNames(
  previous: ResolvedBasemapStyleLayer,
  next: ResolvedBasemapStyleLayer
): string[] {
  const names = new Set([...Object.keys(previous.paint || {}), ...Object.keys(next.paint || {})]);
  return [...names].filter(name => !name.endsWith(TRANSITION_SUFFIX));
}

function isSamePaintValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The paint transitions of a basemap, as MapLibre GL JS runs them when a style changes by diff: a
 * paint value that changes goes from its old value to its new value over the `duration` of its
 * `<property>-transition`, or else of the style's `transition` (300 ms by default), after its
 * `delay`. Numbers and colors interpolate on the ease-in-out curve of `easeTransition`. Other
 * values, such as per-feature values and strings, change at the end.
 *
 * `apply` gives the style to draw: each layer with a transition takes a copy of its paint with
 * the values of the moment. The copy of a layer is the same object for the whole transition and
 * after it, so that the caches of the layer's filtered features stay valid.
 */
export class PaintTransitions {
  private layers = new Map<string, LayerTransitions>();
  /** The layer drawn for each style layer that had a transition. */
  private drawnLayers = new WeakMap<ResolvedBasemapStyleLayer, ResolvedBasemapStyleLayer>();
  /** The last style that `apply` gave, and the style it was made from. */
  private applied: {style: ResolvedBasemapStyle; drawn: ResolvedBasemapStyle} | null = null;

  /** Whether a transition has not drawn its final value yet. */
  get isActive(): boolean {
    return this.layers.size > 0;
  }

  /**
   * Starts the transitions of a change by diff from `previous` to `next` at `now`. Each paint
   * value of a layer that changes starts from what the layer showed at `now`. A layer whose id is
   * new, or whose type changed, has no transitions.
   */
  update(previous: ResolvedBasemapStyle, next: ResolvedBasemapStyle, now: number): void {
    const previousLayers = new Map(previous.layers.map(layer => [layer.id, layer]));
    const layers = new Map<string, LayerTransitions>();
    for (const layer of next.layers) {
      const previousLayer = previousLayers.get(layer.id);
      if (!previousLayer || previousLayer.type !== layer.type) {
        continue;
      }
      const running = this.layers.get(layer.id);
      const properties = new Map(running?.target === previousLayer ? running.properties : []);
      if (previousLayer !== layer) {
        for (const name of getPaintPropertyNames(previousLayer, layer)) {
          const value = layer.paint?.[name];
          const previousValue = previousLayer.paint?.[name];
          if (isSamePaintValue(previousValue, value)) {
            continue;
          }
          const {duration, delay} = getPaintTransitionOptions(next.transition, layer, name);
          if (!isTransitionable(name) || !(duration + delay > 0)) {
            properties.delete(name);
            continue;
          }
          const step = createStep(name, value);
          step.prior = properties.get(name) ?? createStep(name, previousValue);
          step.begin = now + delay;
          step.end = step.begin + duration;
          properties.set(name, step);
        }
      }
      if (properties.size) {
        layers.set(layer.id, {target: layer, properties});
      }
    }
    this.layers = layers;
  }

  /**
   * The style to draw at `now` and `zoom`: `style`, with each layer that has a transition replaced
   * by its copy with the paint values of the moment. Without transitions, it is `style`. A
   * transition that is complete is removed. A value that reads `["global-state", ...]` is
   * evaluated with `globalState`.
   */
  apply(
    style: ResolvedBasemapStyle,
    zoom: number,
    now: number,
    globalState?: Readonly<Record<string, unknown>>
  ): ResolvedBasemapStyle {
    let changed = false;
    // A transition of a layer that is not in the style, or that is not the same layer object,
    // stops: the style changed without a diff, and its values draw at once.
    const targets = new Set(style.layers);
    for (const [id, {target}] of this.layers) {
      if (!targets.has(target)) {
        this.layers.delete(id);
      }
    }
    const layers = style.layers.map(layer => {
      const transitions = this.layers.get(layer.id);
      const running = transitions?.target === layer ? transitions : null;
      let drawn = this.drawnLayers.get(layer);
      if (!running && !drawn) {
        return layer;
      }
      if (!drawn) {
        drawn = {...layer};
        this.drawnLayers.set(layer, drawn);
      }
      if (running) {
        const paint: Record<string, unknown> = {...layer.paint};
        for (const [name, step] of running.properties) {
          const {input} = sampleStep(step, name, zoom, now, globalState);
          if (input === undefined) {
            delete paint[name];
          } else {
            paint[name] = input;
          }
          if (!step.prior) {
            running.properties.delete(name);
          }
        }
        if (!running.properties.size) {
          this.layers.delete(layer.id);
        }
        drawn.paint = running.properties.size ? paint : layer.paint;
        changed = true;
      }
      return drawn;
    });
    if (layers.every((layer, index) => layer === style.layers[index])) {
      this.applied = null;
      return style;
    }
    if (!changed && this.applied?.style === style) {
      return this.applied.drawn;
    }
    const drawn = {...style, layers};
    this.applied = {style, drawn};
    return drawn;
  }
}
