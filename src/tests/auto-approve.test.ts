import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(process.cwd());

/** 从 muse_scripts.rs 中提取自动批准脚本块，保证测试直接执行真实生产代码 */
function extractAutoApproveScript(): string {
  const rs = fs.readFileSync(path.join(ROOT, "windows/src-tauri/src/muse_scripts.rs"), "utf8");
  const startMarker = "// Auto-approve watcher (v2.4:";
  const endMarker = "// Text-selection floating quote reply button";
  const start = rs.indexOf(startMarker);
  const end = rs.indexOf(endMarker);
  assert.ok(start >= 0 && end > start, "应能定位 muse_scripts.rs 中的自动批准脚本段");
  return rs.slice(start, end);
}

interface FakeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

class FakeEvent {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  key?: string;
  code?: string;
  keyCode?: number;
  which?: number;
  button?: number;
  ctrlKey?: boolean;
  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    Object.assign(this, init);
  }
}

class FakeElement {
  tagName: string;
  id = "";
  className = "";
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  hidden = false;
  disabled = false;
  checked = false;
  nodeType = 1;
  offsetParent: FakeElement | null = null;
  textContentValue = "";
  rect: FakeRect = { left: 10, top: 10, right: 110, bottom: 42, width: 100, height: 32 };
  style = { display: "block", visibility: "visible", opacity: "1", maxHeight: "none", overflow: "visible", overflowY: "visible" };
  listeners = new Map<string, Array<(ev: FakeEvent) => void>>();
  dispatchedEvents: FakeEvent[] = [];
  clickCount = 0;
  isConnected = true;

  constructor(tagName: string, text = "") {
    this.tagName = tagName.toUpperCase();
    this.textContentValue = text;
  }

  get textContent(): string {
    if (this.children.length === 0) return this.textContentValue;
    return this.textContentValue + this.children.map((c) => c.textContent).join(" ");
  }

  set textContent(v: string) {
    this.textContentValue = v;
  }

  get nextElementSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentElement.children.length
      ? this.parentElement.children[idx + 1]
      : null;
  }

  get previousElementSibling(): FakeElement | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx > 0 ? this.parentElement.children[idx - 1] : null;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    child.offsetParent = this;
    this.children.push(child);
    return child;
  }

  setAttribute(name: string, val: string): void {
    const k = name.toLowerCase();
    this.attrs.set(k, String(val));
    if (k === "id") this.id = String(val);
    if (k === "class") this.className = String(val);
  }

  getAttribute(name: string): string | null {
    const k = name.toLowerCase();
    if (k === "id" && this.id) return this.id;
    if (k === "class" && this.className) return this.className;
    return this.attrs.has(k) ? (this.attrs.get(k) as string) : null;
  }

  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null;
  }

  getBoundingClientRect(): FakeRect {
    return this.rect;
  }

  focus(): void {}

  addEventListener(type: string, fn: (ev: FakeEvent) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatchEvent(ev: FakeEvent): boolean {
    this.dispatchedEvents.push(ev);
    const list = this.listeners.get(ev.type) ?? [];
    for (const fn of list) fn(ev);
    return true;
  }

  click(): void {
    this.clickCount += 1;
    this.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
  }

  matchesSingle(rawSel: string): boolean {
    const sel = rawSel.trim();
    if (!sel) return false;
    if (sel === "button") return this.tagName === "BUTTON";
    if (sel === "dialog") return this.tagName === "DIALOG";
    if (sel === "textarea") return this.tagName === "TEXTAREA";
    if (sel === "header" || sel === "nav" || sel === "footer" || sel === "pre" || sel === "code" || sel === "form" || sel === "li" || sel === "svg") {
      return this.tagName === sel.toUpperCase();
    }
    if (sel === "div[tabindex]") return this.tagName === "DIV" && this.hasAttribute("tabindex");
    if (sel === 'input[type="checkbox"]') return this.tagName === "INPUT" && this.getAttribute("type") === "checkbox";
    if (sel === "[contenteditable]") return this.hasAttribute("contenteditable");
    if (sel === '[contenteditable="true"]') return this.getAttribute("contenteditable") === "true";
    if (sel === "[hidden]") return this.hidden || this.hasAttribute("hidden");
    const attrEq = sel.match(/^\[([a-z0-9-]+)="([^"]+)"\]$/i);
    if (attrEq) return (this.getAttribute(attrEq[1]) ?? "").toLowerCase() === attrEq[2].toLowerCase();
    const attrHas = sel.match(/^\[([a-z0-9-]+)\]$/i);
    if (attrHas) return this.hasAttribute(attrHas[1]);
    const attrContains = sel.match(/^\[([a-z0-9-]+)\*="([^"]+)"(?:\s+i)?\]$/i);
    if (attrContains) {
      return (this.getAttribute(attrContains[1]) ?? "").toLowerCase().includes(attrContains[2].toLowerCase());
    }
    return false;
  }

  matches(selectorList: string): boolean {
    return selectorList.split(",").some((s) => this.matchesSingle(s));
  }

  closest(selectorList: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selectorList: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const ch of node.children) {
        if (ch.matches(selectorList)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selectorList: string): FakeElement | null {
    return this.querySelectorAll(selectorList)[0] ?? null;
  }
}

interface FakeDomEnv {
  body: FakeElement;
  document: Record<string, unknown>;
  window: Record<string, unknown>;
  runPendingTimers: (ms: number) => void;
}

function createFakeDom(opts: {
  autoApprove?: boolean;
  preferAlways?: boolean;
  allowAllPermissions?: boolean;
  cooldownMs?: number;
} = {}): FakeDomEnv {
  const html = new FakeElement("html");
  const body = new FakeElement("body");
  html.appendChild(body);
  html.offsetParent = html;
  body.offsetParent = html;

  let now = 1_000_000;
  let nextTimerId = 1;
  const timers: Array<{ id: number; at: number; fn: () => void; cancelled: boolean }> = [];

  const FakeDate = {
    now: () => now,
  };

  const doc: Record<string, unknown> = {
    hidden: false,
    documentElement: html,
    body,
    activeElement: null,
    querySelectorAll: (sel: string) => html.querySelectorAll(sel),
    querySelector: (sel: string) => html.querySelector(sel),
    getElementById: (id: string) => {
      const walk = (n: FakeElement): FakeElement | null => {
        if (n.id === id) return n;
        for (const ch of n.children) {
          const hit = walk(ch);
          if (hit) return hit;
        }
        return null;
      };
      return walk(html);
    },
    addEventListener: () => {},
  };

  const win: Record<string, unknown> = {
    innerWidth: 1440,
    innerHeight: 900,
    __museAutoApprove: opts.autoApprove ?? true,
    __museAutoApprovePreferAlways: opts.preferAlways ?? false,
    __museAutoApproveAllPermissions: opts.allowAllPermissions ?? false,
    __museAutoApproveCooldownMs: opts.cooldownMs ?? 1200,
    __museAutoApproveExtraDanger: "",
    __museAutoApproveCount: 0,
  };

  class NoopObserver {
    observe(): void {}
    disconnect(): void {}
  }

  const ctx = vm.createContext({
    window: win,
    document: doc,
    Date: FakeDate,
    WeakMap,
    Set,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    RegExp,
    PointerEvent: FakeEvent,
    MouseEvent: FakeEvent,
    KeyboardEvent: FakeEvent,
    MutationObserver: NoopObserver,
    getComputedStyle: (el: FakeElement) => el.style,
    setTimeout: (fn: () => void, delay = 0) => {
      const id = nextTimerId++;
      timers.push({ id, at: now + Math.max(0, delay), fn, cancelled: false });
      return id;
    },
    clearTimeout: (id: number) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cancelled = true;
    },
    setInterval: () => 1,
    clearInterval: () => {},
    CSS: { escape: (s: string) => s },
  });

  vm.runInContext(extractAutoApproveScript(), ctx, { filename: "muse_scripts_auto_approve.js" });

  const runPendingTimers = (ms: number): void => {
    const endAt = now + ms;
    while (true) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers.find((t) => !t.cancelled && t.at <= endAt);
      if (!next) break;
      next.cancelled = true;
      now = next.at;
      next.fn();
    }
    now = endAt;
  };

  return { body, document: doc, window: win, runPendingTimers };
}

test("主聊天内联审批卡在右侧栏超过 120 个任务按钮之后仍能被命中", () => {
  const env = createFakeDom({ autoApprove: true, preferAlways: false });

  // 模拟主聊天区审批卡（在 DOM 中位于右侧栏之前）
  const card = new FakeElement("div", "需要你的允许：使用浏览器访问 example.com");
  const denyBtn = new FakeElement("button", "拒绝");
  const allowBtn = new FakeElement("button", "允许");
  card.appendChild(denyBtn);
  card.appendChild(allowBtn);
  env.body.appendChild(card);

  // 模拟右侧栏 120+ 预定任务/侧聊按钮，位于审批卡之后
  const sidebar = new FakeElement("div");
  for (let i = 0; i < 125; i++) {
    sidebar.appendChild(new FakeElement("button", `任务卡片 ${i}`));
  }
  env.body.appendChild(sidebar);

  assert.equal((env.window.__museHasPendingApproval as () => boolean)(), true);
  assert.equal((env.window.__museScanAutoApprove as () => boolean)(), true);
  assert.equal(allowBtn.clickCount, 1);
  assert.equal(denyBtn.clickCount, 0);
  assert.equal(env.window.__museAutoApproveCount, 1);
});

test("allowAllPermissions 开启时含删除/订阅词的工具审批可通过，普通取消/确认删除框仍拦截", () => {
  // 1) 工具权限框（带强拒绝按钮 + 含“订阅”“删除”文本）
  const toolEnv = createFakeDom({ autoApprove: true, allowAllPermissions: true });
  const dialog = new FakeElement("div", "请求允许执行工具：刷新订阅列表并删除临时缓存");
  dialog.setAttribute("role", "dialog");
  const denyBtn = new FakeElement("button", "拒绝");
  const allowBtn = new FakeElement("button", "允许");
  dialog.appendChild(denyBtn);
  dialog.appendChild(allowBtn);
  toolEnv.body.appendChild(dialog);

  assert.equal((toolEnv.window.__museScanAutoApprove as () => boolean)(), true);
  assert.equal(allowBtn.clickCount, 1);

  // 2) 普通删除对话确认弹窗（仅“取消”/“确认”，无强拒绝按钮）必须拦截
  const delEnv = createFakeDom({ autoApprove: true, allowAllPermissions: true });
  const delDialog = new FakeElement("div", "确认删除该对话？");
  delDialog.setAttribute("role", "dialog");
  const cancelBtn = new FakeElement("button", "取消");
  const confirmBtn = new FakeElement("button", "确认");
  delDialog.appendChild(cancelBtn);
  delDialog.appendChild(confirmBtn);
  delEnv.body.appendChild(delDialog);

  assert.equal((delEnv.window.__museScanAutoApprove as () => boolean)(), false);
  assert.equal(confirmBtn.clickCount, 0);
});

test("拆分按钮配合 Radix pointerdown 菜单可自动展开并点击始终允许（不触发二次翻转关闭）", () => {
  const env = createFakeDom({ autoApprove: true, preferAlways: true });

  const card = new FakeElement("div", "需要你的允许：运行工具查询状态");
  const denyBtn = new FakeElement("button", "拒绝");
  const group = new FakeElement("div");
  const allowBtn = new FakeElement("button", "允许");
  allowBtn.rect = { left: 100, top: 200, right: 180, bottom: 236, width: 80, height: 36 };

  const chevronBtn = new FakeElement("button", "");
  chevronBtn.id = "radix-trigger-1";
  chevronBtn.setAttribute("aria-haspopup", "menu");
  chevronBtn.setAttribute("aria-expanded", "false");
  chevronBtn.setAttribute("data-state", "closed");
  chevronBtn.setAttribute("aria-controls", "radix-menu-1");
  chevronBtn.rect = { left: 181, top: 200, right: 213, bottom: 236, width: 32, height: 36 };

  let menuEl: FakeElement | null = null;
  let alwaysItem: FakeElement | null = null;
  let onceItem: FakeElement | null = null;

  chevronBtn.addEventListener("pointerdown", () => {
    const open = chevronBtn.getAttribute("data-state") === "open";
    chevronBtn.setAttribute("data-state", open ? "closed" : "open");
    chevronBtn.setAttribute("aria-expanded", open ? "false" : "true");
    if (!open && !menuEl) {
      menuEl = new FakeElement("div");
      menuEl.id = "radix-menu-1";
      menuEl.setAttribute("role", "menu");
      onceItem = new FakeElement("div", "仅允许一次");
      onceItem.setAttribute("role", "menuitem");
      alwaysItem = new FakeElement("div", "始终允许");
      alwaysItem.setAttribute("role", "menuitem");
      menuEl.appendChild(onceItem);
      menuEl.appendChild(alwaysItem);
      env.body.appendChild(menuEl);
    }
  });

  group.appendChild(allowBtn);
  group.appendChild(chevronBtn);
  card.appendChild(denyBtn);
  card.appendChild(group);
  env.body.appendChild(card);

  assert.equal((env.window.__museScanAutoApprove as () => boolean)(), true);
  env.runPendingTimers(200);

  assert.equal(chevronBtn.clickCount, 0, "Radix pointerdown 已展开菜单时不应补调 click()");
  assert.equal(allowBtn.clickCount, 0, "命中始终允许菜单项后不应点击单次允许主按钮");
  assert.equal((onceItem as unknown as FakeElement).clickCount, 0);
  assert.equal((alwaysItem as unknown as FakeElement).clickCount, 1);
  assert.equal(env.window.__museAutoApproveCount, 1);
});

test("拆分按钮配合普通 onClick 下拉菜单可自动补调 click 并点击始终允许", () => {
  const env = createFakeDom({ autoApprove: true, preferAlways: true });

  const card = new FakeElement("div", "Muse wants to use the browser");
  const denyBtn = new FakeElement("button", "Deny");
  const group = new FakeElement("div");
  const allowBtn = new FakeElement("button", "Allow");
  allowBtn.rect = { left: 100, top: 200, right: 180, bottom: 236, width: 80, height: 36 };

  const chevronBtn = new FakeElement("button", "▾");
  chevronBtn.rect = { left: 181, top: 200, right: 213, bottom: 236, width: 32, height: 36 };

  let alwaysItem: FakeElement | null = null;
  chevronBtn.addEventListener("click", () => {
    const menu = new FakeElement("div");
    menu.setAttribute("role", "menu");
    alwaysItem = new FakeElement("button", "Always allow for this site");
    alwaysItem.setAttribute("role", "menuitem");
    menu.appendChild(alwaysItem);
    env.body.appendChild(menu);
  });

  group.appendChild(allowBtn);
  group.appendChild(chevronBtn);
  card.appendChild(denyBtn);
  card.appendChild(group);
  env.body.appendChild(card);

  assert.equal((env.window.__museScanAutoApprove as () => boolean)(), true);
  env.runPendingTimers(300);

  assert.equal(chevronBtn.clickCount, 1, "pointerdown 未打开菜单时应补调一次 click()");
  assert.equal(allowBtn.clickCount, 0);
  assert.equal((alwaysItem as unknown as FakeElement).clickCount, 1);
  assert.equal(env.window.__museAutoApproveCount, 1);
});

test("下拉菜单内无始终允许项时安全发送 Escape 并回退点击主允许按钮", () => {
  const env = createFakeDom({ autoApprove: true, preferAlways: true });

  const card = new FakeElement("div", "请求允许访问此网站");
  const denyBtn = new FakeElement("button", "拒绝");
  const group = new FakeElement("div");
  const allowBtn = new FakeElement("button", "允许");
  allowBtn.rect = { left: 100, top: 200, right: 180, bottom: 236, width: 80, height: 36 };

  const chevronBtn = new FakeElement("button", "▾");
  chevronBtn.setAttribute("aria-haspopup", "menu");
  chevronBtn.setAttribute("aria-expanded", "false");
  chevronBtn.rect = { left: 181, top: 200, right: 213, bottom: 236, width: 32, height: 36 };

  chevronBtn.addEventListener("pointerdown", () => {
    chevronBtn.setAttribute("aria-expanded", "true");
    const menu = new FakeElement("div");
    menu.setAttribute("role", "menu");
    const detailItem = new FakeElement("div", "查看详情");
    detailItem.setAttribute("role", "menuitem");
    menu.appendChild(detailItem);
    env.body.appendChild(menu);
  });

  group.appendChild(allowBtn);
  group.appendChild(chevronBtn);
  card.appendChild(denyBtn);
  card.appendChild(group);
  env.body.appendChild(card);

  assert.equal((env.window.__museScanAutoApprove as () => boolean)(), true);
  env.runPendingTimers(500);

  assert.ok(
    chevronBtn.dispatchedEvents.some((e) => e.type === "keydown" && e.key === "Escape"),
    "未找到始终允许项时应先派发 Escape 关闭菜单"
  );
  assert.equal(allowBtn.clickCount, 1, "应安全回退点击主允许按钮");
  assert.equal(env.window.__museAutoApproveCount, 1);
});

test("Windows 与 macOS 自动批准脚本均已移除 slice(-80) 且语法有效", () => {
  const winRs = fs.readFileSync(path.join(ROOT, "windows/src-tauri/src/muse_scripts.rs"), "utf8");
  const macSwift = fs.readFileSync(path.join(ROOT, "macos/Sources/MuseScripts.swift"), "utf8");

  for (const [label, src] of [
    ["windows muse_scripts.rs", winRs],
    ["macos MuseScripts.swift", macSwift],
  ] as const) {
    assert.ok(!src.includes("allBtns.slice(-80)"), `${label} 不应保留 allBtns.slice(-80)`);
    assert.ok(src.includes("findAlwaysDropdownTrigger"), `${label} 应包含 findAlwaysDropdownTrigger`);
    assert.ok(src.includes("openDropdownAndApprove"), `${label} 应包含 openDropdownAndApprove`);
    assert.ok(src.includes("isIgnoredAncestor"), `${label} 应包含 isIgnoredAncestor`);
  }

  const m = winRs.match(/pub const RUNTIME_INIT_JS: &str = r####"([\s\S]*?)"####;/);
  assert.ok(m, "应能提取 RUNTIME_INIT_JS");
  assert.doesNotThrow(() => new Function(m[1]), "RUNTIME_INIT_JS 语法必须零错误");
});
