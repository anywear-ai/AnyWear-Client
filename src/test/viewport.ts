type ChangeListener = () => void;

const queryLists = new Map<string, MediaQueryList>();

function evaluate(query: string): boolean {
  const min = /min-width:\s*(\d+)px/.exec(query);
  const max = /max-width:\s*(\d+)px/.exec(query);
  if (min && !(window.innerWidth >= Number(min[1]))) return false;
  if (max && !(window.innerWidth <= Number(max[1]))) return false;
  return true;
}

function queryList(query: string): MediaQueryList {
  const existing = queryLists.get(query);
  if (existing !== undefined) return existing;
  const listeners = new Set<ChangeListener>();
  const list = {
    get matches() {
      return evaluate(query);
    },
    media: query,
    onchange: null,
    addListener: (listener: ChangeListener) => listeners.add(listener),
    removeListener: (listener: ChangeListener) => listeners.delete(listener),
    addEventListener: (_type: string, listener: ChangeListener) => listeners.add(listener),
    removeEventListener: (_type: string, listener: ChangeListener) => listeners.delete(listener),
    dispatchEvent: () => false,
    _notify: () => {
      for (const listener of [...listeners]) listener();
      (list as { onchange?: (() => void) | null }).onchange?.();
    },
  };
  queryLists.set(query, list as unknown as MediaQueryList);
  return list as unknown as MediaQueryList;
}

/** Installs a width-responsive matchMedia stub for jsdom component tests. */
export function installTestMatchMedia(): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => queryList(query),
  });
}

export function setTestViewportWidth(width: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, writable: true, configurable: true });
  for (const list of queryLists.values()) {
    (list as unknown as { _notify: () => void })._notify();
  }
}
