export type Filter = "all" | "in_stock" | "out_of_stock";
export type Tab = "pantry" | "meals" | "grocery" | "history" | "nutrition" | "targets" | "integrations";

export interface UrlState {
  tab: Tab;
  filter: Filter;
  search: string;
  category: string | undefined;
  from: string | undefined;
  to: string | undefined;
}

const STORAGE_KEY_TAB = "last_tab";

const TAB_PATHS: Record<Tab, string> = {
  pantry: "/pantry",
  meals: "/meal-plan",
  grocery: "/grocery",
  history: "/history",
  nutrition: "/nutrition",
  targets: "/targets",
  integrations: "/integrations",
};

const TABS = Object.keys(TAB_PATHS) as Tab[];

export function rememberTab(tab: Tab): void {
  localStorage.setItem(STORAGE_KEY_TAB, tab);
}

function rememberedTab(): Tab {
  const saved = localStorage.getItem(STORAGE_KEY_TAB);
  return TABS.find((t) => t === saved) ?? "meals";
}

export function parseUrl(): UrlState {
  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  return {
    // A path naming a tab wins; "/" (how the installed app opens) restores the last one.
    tab: TABS.find((t) => TAB_PATHS[t] === path) ?? rememberedTab(),
    filter: (params.get("filter") ?? "all") as Filter,
    search: params.get("search") ?? "",
    category: params.get("category") ?? undefined,
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
  };
}

function buildUrl(state: UrlState): string {
  const path = TAB_PATHS[state.tab];
  const params = new URLSearchParams();
  if (state.filter !== "all") params.set("filter", state.filter);
  if (state.search) params.set("search", state.search);
  if (state.category) params.set("category", state.category);
  if (state.tab === "meals") {
    if (state.from) params.set("from", state.from);
    if (state.to) params.set("to", state.to);
  }
  const qs = params.toString();
  return qs ? `${path}?${qs}` : path;
}

export function pushUrl(state: UrlState): void {
  history.pushState(state, "", buildUrl(state));
}

export function replaceUrl(state: UrlState): void {
  history.replaceState(state, "", buildUrl(state));
}

export function localDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function inferInitialView(from: string | undefined, to: string | undefined): string {
  if (!from) return "dayGridMonth";
  if (!to) return "dayGridWeek";
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  return days <= 8 ? "dayGridWeek" : "dayGridMonth";
}
