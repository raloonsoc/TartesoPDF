export type PanelTab = 'pages' | 'outline';

export type PanelTabs = {
  getActive(): PanelTab | undefined;
  setSearching(searching: boolean): void;
  onChange(listener: () => void): void;
};

type PanelTabsElements = {
  readonly tabList: ViewerElement;
  readonly pagesTab: ViewerElement;
  readonly pagesPanel: ViewerElement;
  readonly outlineTab: ViewerElement;
  readonly outlinePanel: ViewerElement;
  readonly results: ViewerElement;
};

export function createPanelTabs(elements: PanelTabsElements): PanelTabs {
  const { tabList, pagesTab, pagesPanel, outlineTab, outlinePanel, results } = elements;
  const listeners: (() => void)[] = [];
  let selected: PanelTab = 'pages';
  let searching = false;

  function markTab(tab: ViewerElement, panel: ViewerElement, name: PanelTab): void {
    const isSelected = selected === name;
    tab.setAttribute('aria-selected', String(isSelected));
    tab.tabIndex = isSelected ? 0 : -1;
    panel.hidden = searching || !isSelected;
  }

  function update(): void {
    markTab(pagesTab, pagesPanel, 'pages');
    markTab(outlineTab, outlinePanel, 'outline');
    tabList.hidden = searching;
    results.hidden = !searching;
    for (const listener of listeners) listener();
  }

  function select(name: PanelTab): void {
    selected = name;
    update();
  }

  pagesTab.addEventListener('click', () => select('pages'));
  outlineTab.addEventListener('click', () => select('outline'));
  tabList.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    select(selected === 'pages' ? 'outline' : 'pages');
    (selected === 'pages' ? pagesTab : outlineTab).focus();
  });
  update();

  return {
    getActive: () => (searching ? undefined : selected),
    setSearching(next) {
      if (next === searching) return;
      searching = next;
      update();
    },
    onChange(listener) {
      listeners.push(listener);
    },
  };
}
