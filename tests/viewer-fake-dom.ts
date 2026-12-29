type Listener = (event: ViewerEvent) => void;

const EMPTY_RECT: ViewerRect = {
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
  x: 0,
  y: 0,
};

export function fakeEvent(values: Partial<ViewerEvent> = {}): ViewerEvent {
  return {
    preventDefault: () => {},
    stopPropagation: () => {},
    target: null,
    currentTarget: null,
    relatedTarget: null,
    clientX: 0,
    clientY: 0,
    button: 0,
    buttons: 0,
    pointerId: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    key: '',
    deltaY: 0,
    deltaMode: 0,
    dataTransfer: null,
    files: null,
    ...values,
  };
}

export class FakeListeners {
  private readonly listeners = new Map<string, Listener[]>();

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  removeEventListener(type: string, listener: Listener): void {
    const kept = (this.listeners.get(type) ?? []).filter((candidate) => candidate !== listener);
    this.listeners.set(type, kept);
  }

  emit(type: string, event: ViewerEvent): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

export class FakeElement extends FakeListeners implements ViewerElement {
  private readonly classes = new Set<string>();
  readonly style = { setProperty: () => {}, removeProperty: () => '' };
  readonly classList = {
    add: (...names: string[]) => {
      for (const name of names) this.classes.add(name);
    },
    remove: (...names: string[]) => {
      for (const name of names) this.classes.delete(name);
    },
    toggle: (name: string, force = !this.classes.has(name)) => {
      if (force) this.classes.add(name);
      else this.classes.delete(name);
      return force;
    },
    contains: (name: string) => this.classes.has(name),
  };
  readonly dataset: Record<string, string | undefined> = {};
  textContent: string | null = '';
  className = '';
  value = '';
  checked = false;
  disabled = false;
  hidden = false;
  title = '';
  tabIndex = 0;
  clientWidth = 0;
  clientHeight = 0;
  scrollTop = 0;
  scrollLeft = 0;
  readonly scrollWidth = 0;
  readonly scrollHeight = 0;
  readonly offsetWidth = 0;
  readonly offsetHeight = 0;
  readonly files = null;
  width = 0;
  height = 0;

  getContext(): null {
    return null;
  }
  setAttribute(): void {}
  getAttribute(): null {
    return null;
  }
  removeAttribute(): void {}
  appendChild(child: ViewerElement): ViewerElement {
    return child;
  }
  append(): void {}
  remove(): void {}
  focus(): void {}
  blur(): void {}
  click(): void {}
  select(): void {}
  scrollIntoView(): void {}
  closest(): null {
    return null;
  }
  querySelector(): null {
    return null;
  }
  querySelectorAll(): ViewerElementList {
    return { length: 0, item: () => null, forEach: () => {} };
  }
  getBoundingClientRect(): ViewerRect {
    return EMPTY_RECT;
  }
  contains(other: ViewerElement | null): boolean {
    return other === this;
  }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  async requestFullscreen(): Promise<void> {}
}

export type FakePage = FakeListeners & {
  readonly created: readonly FakeElement[];
  getElementById(id: string): FakeElement;
};

function createFakePage(): FakePage {
  const created: FakeElement[] = [];
  const known = new Map<string, FakeElement>();
  return Object.assign(new FakeListeners(), {
    created,
    createElement(): FakeElement {
      const element = new FakeElement();
      created.push(element);
      return element;
    },
    getElementById(id: string): FakeElement {
      const element = known.get(id) ?? new FakeElement();
      known.set(id, element);
      return element;
    },
  });
}

export function withFakePage<T>(run: (page: FakePage) => T): T {
  const page = createFakePage();
  const values = {
    document: page,
    window: Object.assign(new FakeListeners(), {
      devicePixelRatio: 1,
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
    }),
    ImageData: class {},
  };
  const previous = Object.entries(values).map(([name, value]) => {
    const existed = Reflect.has(globalThis, name);
    const original: unknown = Reflect.get(globalThis, name);
    Reflect.set(globalThis, name, value);
    return { name, existed, original };
  });
  function restore(): void {
    for (const { name, existed, original } of previous) {
      if (existed) Reflect.set(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
  let result: T;
  try {
    result = run(page);
  } catch (error) {
    restore();
    throw error;
  }
  if (result instanceof Promise) void result.then(restore, restore);
  else restore();
  return result;
}
