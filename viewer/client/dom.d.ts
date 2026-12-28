interface ViewerStyle {
  setProperty(name: string, value: string): void;
  removeProperty(name: string): string;
}

interface ViewerClassList {
  add(...names: string[]): void;
  remove(...names: string[]): void;
  toggle(name: string, force?: boolean): boolean;
  contains(name: string): boolean;
}

interface ViewerRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
}

interface ViewerListenerOptions {
  readonly passive?: boolean;
  readonly capture?: boolean;
  readonly once?: boolean;
}

interface ViewerEvent {
  preventDefault(): void;
  stopPropagation(): void;
  readonly target: ViewerElement | null;
  readonly currentTarget: ViewerElement | null;
  readonly relatedTarget: ViewerElement | null;
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  readonly buttons: number;
  readonly pointerId: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly repeat: boolean;
  readonly key: string;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly dataTransfer: ViewerDataTransfer | null;
  readonly files: ViewerFileList | null;
}

interface ViewerFile {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface ViewerFileList {
  readonly length: number;
  item(index: number): ViewerFile | null;
}

interface ViewerDataTransfer {
  readonly types: readonly string[];
  readonly files: ViewerFileList;
  dropEffect: string;
}

interface ViewerElement {
  readonly style: ViewerStyle;
  readonly classList: ViewerClassList;
  readonly dataset: Record<string, string | undefined>;
  textContent: string | null;
  className: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  title: string;
  tabIndex: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  scrollTop: number;
  scrollLeft: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly offsetWidth: number;
  readonly offsetHeight: number;
  readonly files: ViewerFileList | null;
  width: number;
  height: number;
  getContext(contextId: '2d'): ViewerContext2D | null;
  addEventListener(
    type: string,
    listener: (event: ViewerEvent) => void,
    options?: boolean | ViewerListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: ViewerEvent) => void,
    options?: boolean | ViewerListenerOptions,
  ): void;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  appendChild(child: ViewerElement): ViewerElement;
  append(...children: (ViewerElement | string)[]): void;
  remove(): void;
  focus(): void;
  blur(): void;
  click(): void;
  select(): void;
  scrollIntoView(options: { readonly block: 'nearest' }): void;
  closest(selector: string): ViewerElement | null;
  querySelector(selector: string): ViewerElement | null;
  querySelectorAll(selector: string): ViewerElementList;
  getBoundingClientRect(): ViewerRect;
  contains(other: ViewerElement | null): boolean;
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
  requestFullscreen(): Promise<void>;
}

interface ViewerElementList {
  readonly length: number;
  item(index: number): ViewerElement | null;
  forEach(callback: (element: ViewerElement) => void): void;
}

interface ViewerContext2D {
  putImageData(image: ViewerImageData, dx: number, dy: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  drawImage(image: ViewerCanvas, dx: number, dy: number, dWidth?: number, dHeight?: number): void;
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  textBaseline: string;
  imageSmoothingQuality: 'low' | 'medium' | 'high';
}

interface ViewerCanvas extends ViewerElement {
  width: number;
  height: number;
  getContext(contextId: '2d'): ViewerContext2D | null;
}

interface ViewerImageData {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

interface ViewerImageDataConstructor {
  new (data: Uint8ClampedArray, width: number, height: number): ViewerImageData;
}

interface ViewerDocument {
  readonly visibilityState: string;
  getElementById(id: string): ViewerElement | null;
  querySelector(selector: string): ViewerElement | null;
  createElement(tag: 'canvas'): ViewerCanvas;
  createElement(tag: string): ViewerElement;
  addEventListener(
    type: string,
    listener: (event: ViewerEvent) => void,
    options?: boolean | ViewerListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: ViewerEvent) => void,
    options?: boolean | ViewerListenerOptions,
  ): void;
  readonly body: ViewerElement;
  readonly documentElement: ViewerElement;
  readonly activeElement: ViewerElement | null;
  readonly fullscreenEnabled: boolean;
  readonly fullscreenElement: ViewerElement | null;
  exitFullscreen(): Promise<void>;
}

interface ViewerWindow {
  readonly devicePixelRatio: number;
  readonly innerWidth: number;
  readonly innerHeight: number;
  addEventListener(
    type: string,
    listener: (event: ViewerEvent) => void,
    options?: boolean | ViewerListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: ViewerEvent) => void,
    options?: boolean | ViewerListenerOptions,
  ): void;
  setTimeout(handler: () => void, timeout?: number): number;
  clearTimeout(handle: number): void;
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(handle: number): void;
  matchMedia(query: string): { readonly matches: boolean };
  open(url: string, target?: string, features?: string): ViewerWindow | null;
}

interface ViewerLocation {
  readonly hash: string;
  readonly href: string;
  readonly pathname: string;
  readonly search: string;
}

interface ViewerHistory {
  replaceState(data: unknown, unused: string, url?: string | null): void;
}

interface ViewerClipboard {
  writeText(value: string): Promise<void>;
}

interface ViewerNavigator {
  readonly clipboard: ViewerClipboard | undefined;
}

declare const document: ViewerDocument;
declare const window: ViewerWindow;
declare const location: ViewerLocation;
declare const history: ViewerHistory;
declare const navigator: ViewerNavigator;
declare const ImageData: ViewerImageDataConstructor;
