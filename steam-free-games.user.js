// ==UserScript==
// @name         Steam 限时免费游戏领取助手
// @namespace    local.steam-free-games
// @version      0.2.2
// @description  只从 Steam 官方商店识别原价大于零且 -100% 限时免费的游戏，并在登录态下安全领取。
// @author       Local
// @match        https://store.steampowered.com/*
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_notification
// @run-at       document-idle
// ==/UserScript==

'use strict';

const STEAM_ORIGIN = 'https://store.steampowered.com';
const SCRIPT_VERSION = '0.2.2';
const STEAM_SEARCH_URL = `${STEAM_ORIGIN}/search/?category1=998&specials=1&maxprice=free&ndl=1&os=win&sort_by=Price_ASC`;
const STEAM_SPECIALS_URL = `${STEAM_ORIGIN}/specials/?l=schinese`;

const CURRENCY_BY_SYMBOL = new Map([
  ['A$', 'AUD'],
  ['C$', 'CAD'],
  ['HK$', 'HKD'],
  ['NT$', 'TWD'],
  ['S$', 'SGD'],
  ['R$', 'BRL'],
  ['US$', 'USD'],
  ['€', 'EUR'],
  ['£', 'GBP'],
  ['¥', 'CNY'],
  ['￥', 'CNY'],
  ['₩', 'KRW'],
  ['₽', 'RUB'],
  ['₹', 'INR'],
  ['฿', 'THB'],
  ['$','USD'],
]);

const CURRENCY_BY_CODE = new Map([
  ['AUD', 'AUD'],
  ['BRL', 'BRL'],
  ['CAD', 'CAD'],
  ['CNY', 'CNY'],
  ['EUR', 'EUR'],
  ['GBP', 'GBP'],
  ['HKD', 'HKD'],
  ['INR', 'INR'],
  ['KRW', 'KRW'],
  ['RUB', 'RUB'],
  ['SGD', 'SGD'],
  ['THB', 'THB'],
  ['TWD', 'TWD'],
  ['USD', 'USD'],
]);

const FREE_WORDS = /^(?:free|免费|gratuit|gratis|бесплатно|無料)$/i;
const BLOCKED_KIND_WORDS = /(?:dlc|soundtrack|demo|试玩|原声带|bundle|捆绑包|tool|工具|software|软件|subscription|订阅)/i;
const BUNDLE_ROW_PATTERN = /(?:bundle|捆绑包|包含\s*\d+\s*个游戏|includes?\s+\d+\s+(?:games|items)|contains?\s+\d+\s+(?:games|items))/i;
const BLOCKED_ACCESS_WORDS = /(?:free\s*weekend|free\s*to\s*play|free\s*play|play\s*for\s*free|免费周末|免费试玩|免费试用|免费畅玩|免费游玩|免费开玩|试玩|仅限试玩|free trial)/i;
const DIRECT_CLAIM_LABEL = /(?:add\s+to\s+(?:your\s+)?(?:steam\s+)?(?:account|library)|添加(?:到|至)(?:您的)?(?:steam)?(?:账户|帐户|库)|加入(?:游戏)?库|免费领取|获取)/i;
const CART_LABEL = /(?:add\s+to\s+cart|加入购物车|添加(?:到|至)购物车)/i;
const LOGIN_BLOCKER = /(?:please\s+log\s+in|sign\s+in\s+to\s+continue|you\s+must\s+be\s+logged\s+in|需要登录|请先登录|登录后继续)/i;
const CHECKOUT_BLOCKER = /(?:not\s+available\s+in\s+your\s+region|not\s+available\s+for\s+purchase|age\s+verification|年龄验证|地区限制|无法在您所在地区购买|需要确认年龄)/i;
const POST_CLAIM_PAGE_PATH = /^\/(?:account\/licenses|checkout|cart)(?:\/|$)/i;
const SUCCESS_CONFIRMATION_SELECTORS = [
  '#checkout_success',
  '.checkout_success',
  '#purchase_success',
  '.purchase_success',
  '.order_confirmation',
  '.transaction_confirmation',
  '[class*="checkout_success"]',
  '[class*="purchase_success"]',
  '[class*="order_confirmation"]',
  '[class*="transaction_complete"]',
  '[data-transaction-status="complete"]',
];
const RUN_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const MONITOR_INTERVAL_MS = 30 * 60 * 1000;
const SEARCH_PAGE_SIZE = 50;
const MAX_SEARCH_PAGES = 10;
const RUN_STORAGE_KEY = 'steam-free-games:run-v1';
const MONITOR_STORAGE_KEY = 'steam-free-games:monitor-v1';
const UI_HOST_ID = 'steam-free-games-helper-host';

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function parseCurrency(text, locale) {
  const normalized = normalizeText(text).toUpperCase();
  const codeMatch = normalized.match(/\b(AUD|BRL|CAD|CNY|EUR|GBP|HKD|INR|KRW|RUB|SGD|THB|TWD|USD)\b/);
  if (codeMatch && CURRENCY_BY_CODE.has(codeMatch[1])) {
    return CURRENCY_BY_CODE.get(codeMatch[1]);
  }

  const symbols = [...CURRENCY_BY_SYMBOL.keys()].sort((a, b) => b.length - a.length);
  const symbol = symbols.find((candidate) => normalized.includes(candidate));
  if (symbol) {
    if (symbol === '$' && /^zh|^cn/i.test(String(locale ?? ''))) {
      return 'USD';
    }
    return CURRENCY_BY_SYMBOL.get(symbol);
  }

  if (/[元圓圆]/.test(normalized)) {
    return 'CNY';
  }
  return null;
}

function parseNumberPart(value) {
  let numeric = normalizeText(value).replace(/[^0-9.,-]/g, '');
  if (!numeric || !/[0-9]/.test(numeric)) {
    return null;
  }

  const negative = numeric.startsWith('-');
  numeric = numeric.replace(/-/g, '');
  const comma = numeric.lastIndexOf(',');
  const dot = numeric.lastIndexOf('.');
  let decimalSeparator = null;
  if (comma >= 0 && dot >= 0) {
    decimalSeparator = comma > dot ? ',' : '.';
  } else if (comma >= 0 && dot < 0) {
    const fractionLength = numeric.length - comma - 1;
    decimalSeparator = fractionLength === 1 || fractionLength === 2 ? ',' : null;
  } else if (dot >= 0) {
    decimalSeparator = '.';
  }

  if (decimalSeparator) {
    const thousandsSeparator = decimalSeparator === ',' ? '.' : ',';
    numeric = numeric.replaceAll(thousandsSeparator, '');
    numeric = numeric.replace(decimalSeparator, '.');
  } else {
    numeric = numeric.replace(/[.,]/g, '');
  }

  const amount = Number(numeric);
  if (!Number.isFinite(amount) || amount < 0) {
    return null;
  }
  return Math.round((negative ? -amount : amount) * 100);
}

function parseSteamMoney(text, locale = '') {
  const normalized = normalizeText(text);
  if (!normalized || FREE_WORDS.test(normalized)) {
    return null;
  }
  const currency = parseCurrency(normalized, locale);
  const numericPart = normalized.match(/-?[0-9][0-9.,]*/);
  if (!currency || !numericPart) {
    return null;
  }
  const minor = parseNumberPart(numericPart[0]);
  if (minor === null) {
    return null;
  }
  return { minor, currency };
}

function parseDiscountPercent(text) {
  const normalized = normalizeText(text);
  const match = normalized.match(/-\s*(\d{1,3})\s*%/);
  if (!match) {
    return null;
  }
  const percent = Number(match[1]);
  return Number.isInteger(percent) && percent >= 0 && percent <= 100 ? percent : null;
}

function normalizeSteamProductUrl(value) {
  try {
    const url = new URL(String(value), STEAM_ORIGIN);
    if (url.origin !== STEAM_ORIGIN || url.protocol !== 'https:') {
      return null;
    }
    const match = url.pathname.match(/^\/app\/(\d+)(?:\/|$)/);
    if (!match) {
      return null;
    }
    return `${STEAM_ORIGIN}/app/${match[1]}/`;
  } catch {
    return null;
  }
}

function normalizeAppId(value) {
  const appid = String(value ?? '').match(/\d+/)?.[0] ?? '';
  return /^\d+$/.test(appid) ? appid : null;
}

function mapSteamSearchRows(rows, now = Date.now()) {
  return (Array.isArray(rows) ? rows : []).map((row) => {
    const title = normalizeText(row?.title);
    const appid = normalizeAppId(row?.appid ?? row?.appId);
    const url = normalizeSteamProductUrl(row?.url);
    const original = parseSteamMoney(row?.original, row?.locale);
    const discountPercent = parseDiscountPercent(row?.discount);
    const final = parseSteamMoney(row?.final, row?.locale) || (
      discountPercent === 100
      && original?.minor > 0
      && FREE_WORDS.test(normalizeText(row?.final))
        ? { minor: 0, currency: original.currency }
        : null
    );
    const kind = normalizeText(row?.kind || 'game').toLowerCase();
    return {
      appid,
      title,
      url,
      discountPercent,
      originalMinor: original?.minor ?? null,
      originalCurrency: original?.currency ?? null,
      finalMinor: final?.minor ?? null,
      finalCurrency: final?.currency ?? null,
      kind,
      freeWeekend: Boolean(row?.freeWeekend),
      freeToPlay: Boolean(row?.freeToPlay),
      demo: Boolean(row?.demo),
      source: normalizeText(row?.source || 'search') || 'search',
      discoveredAt: Number.isFinite(now) ? now : Date.now(),
    };
  });
}

function filterLimitedFreeCandidates(candidates) {
  return (Array.isArray(candidates) ? candidates : []).filter((candidate) => {
    if (!candidate || !candidate.appid || !candidate.title || !candidate.url) {
      return false;
    }
    if (candidate.discountPercent !== 100 || candidate.originalMinor <= 0 || candidate.finalMinor !== 0) {
      return false;
    }
    if (candidate.kind !== 'game' || candidate.freeWeekend || candidate.freeToPlay || candidate.demo) {
      return false;
    }
    return !BLOCKED_KIND_WORDS.test(candidate.title) && !BLOCKED_ACCESS_WORDS.test(candidate.title);
  });
}

function normalizeTitle(value) {
  return normalizeText(value)
    .toLowerCase()
    .replace(/[™®©]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function titlesMatch(left, right) {
  const normalizedLeft = normalizeTitle(left);
  const normalizedRight = normalizeTitle(right);
  if (!normalizedLeft || !normalizedRight) {
    return false;
  }
  return normalizedLeft === normalizedRight
    || normalizedLeft.includes(normalizedRight)
    || normalizedRight.includes(normalizedLeft);
}

function isConfirmedLimitedFreeProduct(facts, target) {
  const targetAppId = normalizeAppId(target?.appid ?? target?.appId);
  const productAppId = normalizeAppId(facts?.appId ?? facts?.appid);
  const targetUrl = normalizeSteamProductUrl(target?.url);
  if (!targetAppId || !productAppId || productAppId !== targetAppId || !targetUrl) {
    return false;
  }
  if (target.discountPercent !== 100 || target.originalMinor <= 0 || target.finalMinor !== 0) {
    return false;
  }
  if (facts.kind !== 'game' || facts.temporaryAccess !== false || facts.ownershipState === 'unknown') {
    return false;
  }
  if (!['owned', 'claimable'].includes(facts.ownershipState)) {
    return false;
  }
  if (Array.isArray(facts.blockers) && facts.blockers.length > 0) {
    return false;
  }
  if (BLOCKED_KIND_WORDS.test(facts.title) || BLOCKED_ACCESS_WORDS.test(facts.title)) {
    return false;
  }
  const hasUsableClaimButton = (facts.claimButtons || [])
    .some((button) => ['direct', 'cart'].includes(button.kind) && !button.disabled);
  const productFinalText = normalizeText(facts.finalText);
  const productShowsPaidPrice = Number.isFinite(facts.finalMinor) && facts.finalMinor > 0;
  const productShowsFreePrice = facts.finalMinor === 0 || FREE_WORDS.test(productFinalText);
  const productHasUnknownPrice = facts.finalMinor == null && productFinalText !== '' && !FREE_WORDS.test(productFinalText);
  const productShowsFreeAccess = productShowsFreePrice || (facts.finalMinor == null && productFinalText === '' && hasUsableClaimButton);
  if (productShowsPaidPrice || productHasUnknownPrice || !productShowsFreeAccess) {
    return false;
  }
  return titlesMatch(facts.title, target.title);
}

function firstParsedMoney(values) {
  for (const value of Array.isArray(values) ? values : []) {
    const parsed = parseSteamMoney(value, '');
    if (parsed) {
      return parsed;
    }
  }
  return null;
}

function hasOwnedSignal(values) {
  const text = (Array.isArray(values) ? values : []).map(normalizeText).join(' ');
  return /(?:in\s+library|already\s+owned|owned|已在库中|已拥有|在游戏库中|已添加到库)/i.test(text);
}

function steamProductSignalsToFacts(signals = {}) {
  const title = normalizeText(signals.titleTexts?.find((value) => normalizeText(value)) || signals.title);
  const appId = normalizeAppId(signals.appId ?? signals.appid);
  const discountPercent = (Array.isArray(signals.discountTexts) ? signals.discountTexts : [])
    .map(parseDiscountPercent)
    .find((value) => value !== null) ?? null;
  const original = firstParsedMoney(signals.originalTexts);
  const parsedFinal = firstParsedMoney(signals.finalTexts);
  const final = parsedFinal || (
    discountPercent === 100
    && original?.minor > 0
    && (Array.isArray(signals.finalTexts) ? signals.finalTexts : []).some((value) => FREE_WORDS.test(normalizeText(value)))
      ? { minor: 0, currency: original.currency }
      : null
  );
  const temporaryAccess = (Array.isArray(signals.temporaryAccessTexts) ? signals.temporaryAccessTexts : [])
    .some((value) => BLOCKED_ACCESS_WORDS.test(normalizeText(value)));
  const blockers = [...new Set((Array.isArray(signals.blockers) ? signals.blockers : [])
    .map(normalizeText)
    .filter(Boolean))];
  const buttons = (Array.isArray(signals.claimButtons) ? signals.claimButtons : [])
    .map((button) => ({
      label: normalizeText(button?.label),
      kind: normalizeText(button?.kind).toLowerCase(),
      disabled: Boolean(button?.disabled),
    }))
    .filter((button) => button.label);
  const hasClaimAction = buttons.some((button) => ['direct', 'cart'].includes(button.kind) && !button.disabled);
  const ownershipState = hasOwnedSignal(signals.ownershipTexts)
    ? 'owned'
    : !temporaryAccess && hasClaimAction
      ? 'claimable'
      : 'unknown';

  return {
    appId,
    title,
    discountPercent,
    originalMinor: original?.minor ?? null,
    originalCurrency: original?.currency ?? null,
    finalMinor: final?.minor ?? null,
    finalCurrency: final?.currency ?? null,
    kind: normalizeText(signals.kind || 'unknown').toLowerCase(),
    temporaryAccess,
    ownershipState,
    claimButtons: buttons,
    blockers,
  };
}

function elementText(element) {
  return normalizeText(element?.textContent ?? element?.innerText ?? '');
}

function firstNonEmptyImageAlt(root) {
  if (!root?.querySelectorAll) {
    return '';
  }
  for (const image of root.querySelectorAll('img[alt]')) {
    const alt = normalizeText(image.getAttribute('alt'));
    if (alt) {
      return alt;
    }
  }
  return '';
}

function firstText(element, selectors) {
  for (const selector of selectors) {
    const candidate = element?.querySelector?.(selector);
    const text = elementText(candidate);
    if (text) {
      return text;
    }
  }
  return '';
}

function steamSpecialCardRoot(link) {
  if (!link) {
    return null;
  }
  const stableCard = link.closest?.([
    '.ImpressionTrackedElement',
    '.salepreview_app',
    '.salepreview',
    '.search_result_row',
    '.tab_item',
  ].join(','));
  if (stableCard) {
    return stableCard;
  }
  let ancestor = link.parentElement;
  for (let depth = 0; ancestor && depth < 6; depth += 1, ancestor = ancestor.parentElement) {
    const priceWidgets = ancestor.querySelectorAll?.('[class*="StoreSalePriceWidgetContainer"]') || [];
    if (priceWidgets.length === 1 && elementText(ancestor).length <= 8000) {
      return ancestor;
    }
  }
  return null;
}

function leafTextValues(root) {
  if (!root?.querySelectorAll) {
    return [];
  }
  const values = [];
  for (const element of [root, ...root.querySelectorAll('*')]) {
    if (element.children?.length > 0) {
      continue;
    }
    const text = elementText(element);
    if (text) {
      values.push(text);
    }
  }
  return [...new Set(values)];
}

function parseSteamSpecialPriceWidget(widget) {
  const leaves = leafTextValues(widget);
  const widgetText = elementText(widget);
  const discountPercent = leaves
    .map(parseDiscountPercent)
    .find((value) => value !== null) ?? parseDiscountPercent(widgetText);
  const moneyValues = leaves.map((value) => parseSteamMoney(value, '')).filter(Boolean);
  const original = moneyValues[0] || null;
  const final = moneyValues[1] || (
    discountPercent === 100
    && original?.minor > 0
    && leaves.some((value) => FREE_WORDS.test(normalizeText(value)))
      ? { minor: 0, currency: original.currency }
      : null
  );
  return {
    discountPercent,
    original,
    final,
    freeText: leaves.find((value) => FREE_WORDS.test(normalizeText(value))) || '',
    text: widgetText,
  };
}

function parseSteamSearchDocument(document, now = Date.now()) {
  if (!document?.querySelectorAll) {
    return [];
  }
  const rows = [...document.querySelectorAll('.search_result_row')].map((row) => {
    const rowText = elementText(row);
    const url = row.getAttribute?.('href') || row.querySelector?.('a[href*="/app/"]')?.getAttribute?.('href') || '';
    return {
      appid: row.getAttribute?.('data-ds-appid') || row.dataset?.dsAppid || normalizeSteamProductUrl(url)?.match(/\/app\/(\d+)/)?.[1],
      title: firstText(row, ['.title', '[data-search-page-item="title"]']),
      url,
      discount: firstText(row, ['.discount_pct', '.search_discount_pct']),
      original: firstText(row, ['.discount_original_price']),
      final: firstText(row, ['.discount_final_price', '.search_price']),
      kind: BUNDLE_ROW_PATTERN.test(rowText) ? 'bundle' : 'game',
      freeWeekend: BLOCKED_ACCESS_WORDS.test(rowText),
      freeToPlay: /free\s*to\s*play|free\s*play|免费畅玩|免费游玩|免费开玩/i.test(rowText),
      demo: /\bdemo\b|试玩/i.test(rowText),
      source: 'search',
    };
  });
  return dedupeCandidates(filterLimitedFreeCandidates(mapSteamSearchRows(rows, now)));
}

function parseSteamSpecialsDocument(document, now = Date.now()) {
  if (!document?.querySelectorAll) {
    return [];
  }
  const rows = [];
  const seen = new Set();
  for (const link of document.querySelectorAll('a[href*="/app/"]')) {
    const url = normalizeSteamProductUrl(link.getAttribute?.('href') || link.href);
    const appid = url?.match(/\/app\/(\d+)/)?.[1];
    if (!appid || seen.has(appid)) {
      continue;
    }
    const card = steamSpecialCardRoot(link);
    const priceWidget = card?.querySelector?.('[class*="StoreSalePriceWidgetContainer"]');
    if (!card || !priceWidget) {
      continue;
    }
    const rowText = elementText(card);
    const price = parseSteamSpecialPriceWidget(priceWidget);
    const title = firstText(card, [
      '.salepreview_name',
      '.tab_item_name',
      '.title',
    ]) || firstNonEmptyImageAlt(card);
    seen.add(appid);
    rows.push({
      appid,
      title,
      url,
      discount: price.discountPercent === null ? '' : `-${price.discountPercent}%`,
      original: price.original ? `${price.original.currency} ${price.original.minor / 100}` : '',
      final: price.final ? `${price.final.currency} ${price.final.minor / 100}` : price.freeText,
      kind: BUNDLE_ROW_PATTERN.test(rowText) ? 'bundle' : 'game',
      freeWeekend: BLOCKED_ACCESS_WORDS.test(rowText),
      freeToPlay: /free\s*to\s*play|free\s*play|免费畅玩|免费游玩|免费开玩/i.test(rowText),
      demo: /\bdemo\b|试玩/i.test(rowText),
      source: 'specials',
    });
  }
  return dedupeCandidates(filterLimitedFreeCandidates(mapSteamSearchRows(rows, now)));
}

function isVisibleElement(element) {
  if (!element || element.hidden || element.disabled) {
    return false;
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
  }
  if (typeof element.getBoundingClientRect === 'function') {
    const rect = element.getBoundingClientRect();
    if (rect && (rect.width === 0 || rect.height === 0)) {
      return false;
    }
  }
  return true;
}

function visibleElements(document, selectors) {
  if (!document?.querySelectorAll) {
    return [];
  }
  const seen = new Set();
  const result = [];
  for (const selector of selectors) {
    for (const element of document.querySelectorAll(selector)) {
      if (!seen.has(element) && isVisibleElement(element)) {
        seen.add(element);
        result.push(element);
      }
    }
  }
  return result;
}

function outermostElements(elements) {
  return elements.filter((element) => !elements.some((other) => other !== element && typeof other.contains === 'function' && other.contains(element)));
}

function firstVisibleText(document, selectors) {
  return visibleElements(document, selectors).map(elementText).find(Boolean) || '';
}

function classifySteamButtonLabel(label) {
  const normalized = normalizeText(label);
  if (!normalized) {
    return null;
  }
  if (DIRECT_CLAIM_LABEL.test(normalized)) {
    return 'direct';
  }
  if (CART_LABEL.test(normalized)) {
    return 'cart';
  }
  return null;
}

function steamProductKind(document, title, purchaseText) {
  const category = document?.querySelector?.('meta[itemprop="applicationCategory"]')?.getAttribute?.('content') || '';
  const combined = `${title} ${category} ${purchaseText}`;
  if (BLOCKED_KIND_WORDS.test(combined)) {
    return 'blocked';
  }
  if (category && !/game/i.test(category)) {
    return normalizeText(category).toLowerCase();
  }
  return 'game';
}

function collectProductClaimButtons(document, root) {
  const source = root?.querySelectorAll ? root : document;
  if (!source?.querySelectorAll) {
    return [];
  }
  const buttons = [];
  const seen = new Set();
  for (const selector of ['button', 'a', '[role="button"]', 'input[type="button"]', 'input[type="submit"]']) {
    for (const element of source.querySelectorAll(selector)) {
      if (seen.has(element) || !isVisibleElement(element)) {
        continue;
      }
      seen.add(element);
      const label = normalizeText(elementText(element) || element.getAttribute?.('aria-label') || element.getAttribute?.('title') || element.getAttribute?.('data-tooltip-text'));
      const kind = classifySteamButtonLabel(label);
      if (!kind) {
        continue;
      }
      buttons.push({
        element,
        label,
        kind,
        disabled: Boolean(element.disabled || element.getAttribute?.('aria-disabled') === 'true'),
      });
    }
  }
  return buttons;
}

function productPurchaseRoot(document, target = {}) {
  const blocks = outermostElements(visibleElements(document, [
    '.game_area_purchase_game',
    '.game_area_purchase_game_wrapper',
  ]));
  const targetTitle = normalizeTitle(target.title);
  const exactBlocks = blocks.filter((block) => {
    const blockTitle = firstText(block, [
      '.game_area_purchase_game_title',
      'h1',
      'h2',
      'h3',
    ]);
    return targetTitle && titlesMatch(blockTitle, target.title) && !/bundle|捆绑包/i.test(blockTitle);
  });
  if (exactBlocks.length === 1) {
    return exactBlocks[0];
  }
  if (blocks.length === 1) {
    return blocks[0];
  }
  return visibleElements(document, [
    '#game_area_purchase',
    '#game_area_purchase_game',
    '#game_area_already_owned',
    '.game_area_already_owned',
  ])[0] || document?.body || null;
}

function getSteamProductFacts(document, target = {}) {
  const targetAppId = normalizeAppId(target.appid ?? target.appId);
  const purchaseRoot = productPurchaseRoot(document, target);
  const purchaseText = elementText(purchaseRoot);
  const title = firstVisibleText(document, ['.apphub_AppName', '#appHubAppName', 'h1[itemprop="name"]']) || normalizeText(target.title);
  const originalText = firstVisibleText(purchaseRoot || document, [
    '.discount_original_price',
    '.game_purchase_discount .discount_original_price',
  ]);
  const finalText = firstVisibleText(purchaseRoot || document, [
    '.discount_final_price',
    '.game_purchase_price',
    '.game_purchase_discount .discount_final_price',
  ]);
  const discountText = firstVisibleText(purchaseRoot || document, [
    '.discount_pct',
    '.game_purchase_discount .discount_pct',
  ]);
  const ownershipTexts = visibleElements(document, [
    '#game_area_already_owned',
    '.game_area_already_owned',
    '[class*="already_owned"]',
    '[class*="in_library"]',
  ]).map(elementText);
  const loginForms = visibleElements(document, ['#loginForm', '.loginbox', '[class*="login_form"]']);
  const blockers = [];
  if (loginForms.length > 0) {
    blockers.push('Steam 登录状态不可用');
  }
  if (CHECKOUT_BLOCKER.test(purchaseText)) {
    blockers.push('商品页存在地区或年龄限制');
  }
  if (visibleElements(document, ['#captcha', '[class*="captcha"]', 'iframe[src*="captcha"]']).length > 0) {
    blockers.push('页面存在验证码或安全检查');
  }
  if (LOGIN_BLOCKER.test(purchaseText)) {
    blockers.push('商品页要求先登录 Steam');
  }
  const buttons = collectProductClaimButtons(document, purchaseRoot);
  const appIdFromUrl = normalizeAppId(document?.location?.href || document?.querySelector?.('meta[property="og:url"]')?.getAttribute?.('content'));
  const signals = {
    appId: appIdFromUrl || targetAppId,
    titleTexts: [title],
    discountTexts: [discountText],
    originalTexts: [originalText],
    finalTexts: [finalText],
    kind: steamProductKind(document, title, purchaseText),
    temporaryAccessTexts: [purchaseText],
    ownershipTexts,
    claimButtons: buttons,
    blockers,
  };
  const facts = steamProductSignalsToFacts(signals);
  return {
    ...facts,
    claimButtons: buttons,
    purchaseText,
    originalText,
    finalText,
    discountText,
  };
}

function buildCurrentProductCandidate(document) {
  const productUrl = normalizeSteamProductUrl(document?.location?.href);
  const appid = productUrl?.match(/\/app\/(\d+)/)?.[1] || null;
  if (!productUrl || !appid) {
    return {
      candidate: null,
      reason: '当前页面不是 Steam 官方游戏商品页，请先打开 /app/<appid>/ 商品页',
    };
  }
  const pageTitle = firstVisibleText(document, ['.apphub_AppName', '#appHubAppName', 'h1[itemprop="name"]']);
  const facts = getSteamProductFacts(document, { appid, title: pageTitle });
  const candidate = {
    appid: facts.appId || appid,
    title: facts.title || pageTitle,
    url: productUrl,
    discountPercent: facts.discountPercent,
    originalMinor: facts.originalMinor,
    originalCurrency: facts.originalCurrency,
    finalMinor: facts.finalMinor,
    finalCurrency: facts.finalCurrency,
    kind: facts.kind,
    freeWeekend: facts.temporaryAccess,
    freeToPlay: BLOCKED_ACCESS_WORDS.test(facts.purchaseText),
    demo: BLOCKED_KIND_WORDS.test(facts.purchaseText),
    source: 'current-product',
    discoveredAt: Date.now(),
  };
  const filtered = filterLimitedFreeCandidates([candidate]);
  if (filtered.length === 1) {
    return { candidate: filtered[0], facts, reason: '当前官方商品页符合限时零价候选条件' };
  }
  return {
    candidate: null,
    facts,
    reason: facts.blockers?.length > 0
      ? facts.blockers.join('；')
      : '当前官方商品页未同时显示原价大于零、-100% 折扣和零价',
  };
}

function dedupeCandidates(candidates) {
  const byAppId = new Map();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    if (!candidate?.appid) {
      continue;
    }
    const previous = byAppId.get(candidate.appid);
    if (!previous || candidate.discoveredAt >= previous.discoveredAt) {
      byAppId.set(candidate.appid, candidate);
    }
  }
  return [...byAppId.values()];
}

function createRunId(now) {
  const suffix = Math.random().toString(36).slice(2, 8);
  return `steam-${now.toString(36)}-${suffix}`;
}

function cloneCandidate(candidate) {
  return {
    ...candidate,
    appid: normalizeAppId(candidate?.appid ?? candidate?.appId),
    title: normalizeText(candidate?.title),
    url: normalizeSteamProductUrl(candidate?.url),
  };
}

function createRun(mode, candidates, now = Date.now()) {
  const queue = dedupeCandidates(filterLimitedFreeCandidates(candidates))
    .map(cloneCandidate)
    .filter((candidate) => candidate.appid && candidate.title && candidate.url);
  return {
    version: 1,
    id: createRunId(now),
    mode: mode === 'claim' ? 'claim' : 'check',
    queue,
    index: 0,
    phase: queue.length > 0 ? 'product' : 'finished',
    results: [],
    cancelled: false,
    reason: queue.length > 0 ? '已建立 Steam 官方限免队列' : '官方搜索页没有符合条件的限免游戏',
    createdAt: now,
    updatedAt: now,
    submitStartedAt: null,
  };
}

function isRunExpired(run, now = Date.now()) {
  return !run || !Number.isFinite(run.createdAt) || now - run.createdAt > RUN_MAX_AGE_MS;
}

function canContinueRun(run, now = Date.now()) {
  return Boolean(run)
    && !run.cancelled
    && !isRunExpired(run, now)
    && !['finished', 'cancelled', 'manual-review', 'error'].includes(run.phase)
    && run.index >= 0
    && run.index < run.queue.length;
}

function advanceRun(run, state, reason, now = Date.now()) {
  if (!run || !Array.isArray(run.queue)) {
    return run;
  }
  const current = run.queue[run.index];
  if (!current) {
    return { ...run, phase: 'finished', updatedAt: now };
  }
  const previousResults = Array.isArray(run.results) ? run.results : [];
  if (previousResults.some((item) => item.appid === current.appid)) {
    return run;
  }
  const result = {
    appid: current.appid,
    title: current.title,
    url: current.url,
    state: normalizeText(state).toLowerCase() || 'manual-review',
    reason: normalizeText(reason) || '未提供处理原因',
    finishedAt: now,
  };
  const nextIndex = run.index + 1;
  return {
    ...run,
    index: nextIndex,
    phase: nextIndex < run.queue.length ? 'product' : 'finished',
    results: [...previousResults, result],
    reason: result.reason,
    updatedAt: now,
    submitStartedAt: null,
  };
}

function markRunCancelled(run, reason, now = Date.now()) {
  if (!run) {
    return run;
  }
  return {
    ...run,
    cancelled: true,
    phase: 'cancelled',
    reason: normalizeText(reason) || '用户手动停止',
    updatedAt: now,
  };
}

function buildSteamSearchPageUrl(start = 0, count = SEARCH_PAGE_SIZE) {
  const url = new URL(STEAM_SEARCH_URL);
  url.searchParams.set('start', String(Math.max(0, Math.floor(start))));
  url.searchParams.set('count', String(Math.max(1, Math.floor(count))));
  return url.toString();
}

function getRuntimeFetch(fetchImpl) {
  if (typeof fetchImpl === 'function') {
    return fetchImpl;
  }
  if (typeof fetch === 'function') {
    return fetch.bind(globalThis);
  }
  throw new Error('当前页面没有可用的官方 Steam 请求能力');
}

function parseHtmlDocument(html) {
  if (typeof DOMParser !== 'function') {
    throw new Error('当前浏览器没有 DOMParser，无法解析 Steam 官方页面');
  }
  return new DOMParser().parseFromString(String(html), 'text/html');
}

async function fetchOfficialSteamSearchPromotions(options = {}) {
  const fetchImpl = getRuntimeFetch(options.fetchImpl);
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const pageSize = Number.isFinite(options.pageSize) ? Math.max(1, Math.floor(options.pageSize)) : SEARCH_PAGE_SIZE;
  const maxPages = Number.isFinite(options.maxPages) ? Math.max(1, Math.floor(options.maxPages)) : MAX_SEARCH_PAGES;
  const allCandidates = [];
  let observedRows = 0;

  for (let page = 0; page < maxPages; page += 1) {
    const response = await fetchImpl(buildSteamSearchPageUrl(page * pageSize, pageSize), {
      credentials: 'include',
      headers: { Accept: 'text/html' },
    });
    if (!response?.ok) {
      throw new Error(`Steam 官方搜索请求失败（HTTP ${response?.status ?? '未知'}）`);
    }
    const document = parseHtmlDocument(await response.text());
    const rows = document.querySelectorAll?.('.search_result_row') || [];
    observedRows += rows.length;
    allCandidates.push(...parseSteamSearchDocument(document, now));
    if (rows.length === 0 || rows.length < pageSize) {
      break;
    }
  }

  return {
    candidates: dedupeCandidates(filterLimitedFreeCandidates(allCandidates)),
    observedRows,
    sourceUrl: STEAM_SEARCH_URL,
    checkedAt: now,
  };
}

function isSteamSpecialsPage(urlValue) {
  try {
    const url = new URL(String(urlValue || ''), STEAM_ORIGIN);
    return url.origin === STEAM_ORIGIN && url.pathname === '/specials/';
  } catch {
    return false;
  }
}

async function fetchOfficialSteamSpecials(options = {}) {
  const fetchImpl = getRuntimeFetch(options.fetchImpl);
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const pageUrl = options.pageUrl || (typeof location !== 'undefined' ? location.href : '');
  const liveCandidates = isSteamSpecialsPage(pageUrl)
    ? parseSteamSpecialsDocument(options.document || (typeof document !== 'undefined' ? document : null), now)
    : [];
  try {
    const response = await fetchImpl(STEAM_SPECIALS_URL, {
      credentials: 'include',
      headers: { Accept: 'text/html' },
    });
    if (!response?.ok) {
      throw new Error(`Steam 官方折扣页请求失败（HTTP ${response?.status ?? '未知'}）`);
    }
    const document = parseHtmlDocument(await response.text());
    const fetchedCandidates = parseSteamSpecialsDocument(document, now);
    return {
      candidates: dedupeCandidates(filterLimitedFreeCandidates([...liveCandidates, ...fetchedCandidates])),
      observedCards: Math.max(liveCandidates.length, fetchedCandidates.length),
      sourceUrl: STEAM_SPECIALS_URL,
      checkedAt: now,
    };
  } catch (error) {
    if (liveCandidates.length > 0) {
      return {
        candidates: liveCandidates,
        observedCards: liveCandidates.length,
        sourceUrl: STEAM_SPECIALS_URL,
        checkedAt: now,
        warning: error?.message || '官方折扣页响应读取失败，已使用当前页面内容',
      };
    }
    throw error;
  }
}

async function fetchOfficialSteamPromotions(options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const sourceErrors = [];
  let searchResult = null;
  let specialsResult = null;
  try {
    searchResult = await fetchOfficialSteamSearchPromotions({ ...options, now });
  } catch (error) {
    sourceErrors.push(error?.message || 'Steam 官方搜索页读取失败');
  }
  try {
    specialsResult = await fetchOfficialSteamSpecials({
      ...options,
      now,
      document: options.document || (typeof document !== 'undefined' ? document : null),
      pageUrl: options.pageUrl || (typeof location !== 'undefined' ? location.href : ''),
    });
    if (specialsResult.warning) {
      sourceErrors.push(specialsResult.warning);
    }
  } catch (error) {
    sourceErrors.push(error?.message || 'Steam 官方折扣页读取失败');
  }

  const candidates = dedupeCandidates(filterLimitedFreeCandidates([
    ...(searchResult?.candidates || []),
    ...(specialsResult?.candidates || []),
  ]));
  if (!searchResult && !specialsResult) {
    throw new Error(sourceErrors.join('；') || 'Steam 官方发现入口均不可用');
  }
  return {
    candidates,
    observedRows: searchResult?.observedRows || 0,
    observedCards: specialsResult?.observedCards || 0,
    sourceUrl: STEAM_SEARCH_URL,
    sourceUrls: [STEAM_SEARCH_URL, STEAM_SPECIALS_URL].filter((url) => (
      url === searchResult?.sourceUrl || url === specialsResult?.sourceUrl
    )),
    sourceErrors,
    checkedAt: now,
  };
}

function classifyClaimAction(document, target) {
  const facts = getSteamProductFacts(document, target);
  if (facts.blockers.length > 0) {
    return { state: 'blocked', button: null, facts, reason: facts.blockers.join('；') };
  }
  if (facts.ownershipState === 'owned') {
    return { state: 'owned', button: null, facts, reason: 'Steam 页面已确认游戏在库中' };
  }
  if (!isConfirmedLimitedFreeProduct(facts, target)) {
    return {
      state: 'blocked',
      button: null,
      facts,
      reason: '商品页未同时确认原价大于零、-100% 折扣、零价和限时免费领取状态',
    };
  }

  const directButtons = facts.claimButtons.filter((button) => button.kind === 'direct' && !button.disabled);
  const cartButtons = facts.claimButtons.filter((button) => button.kind === 'cart' && !button.disabled);
  if (directButtons.length === 1) {
    return { state: 'claimable', button: directButtons[0].element, facts, reason: '发现唯一 Steam 免费入库按钮' };
  }
  if (directButtons.length > 1) {
    return { state: 'blocked', button: null, facts, reason: 'Steam 页面存在多个免费入库按钮，无法确认商品唯一性' };
  }
  if (cartButtons.length === 1) {
    return { state: 'cart', button: cartButtons[0].element, facts, reason: 'Steam 页面要求进入购物车后继续确认零价' };
  }
  if (cartButtons.length > 1) {
    return { state: 'blocked', button: null, facts, reason: 'Steam 页面存在多个购物车按钮，无法确认商品唯一性' };
  }
  return { state: 'unknown', button: null, facts, reason: '未发现唯一且明确的 Steam 免费入库按钮' };
}

function checkoutRoot(document) {
  return outermostElements(visibleElements(document, [
    '#cart_area',
    '#checkout_form',
    '.cart_area',
    '.checkout_content',
    'main',
  ]));
}

function collectVisibleTexts(root, selectors) {
  if (!root?.querySelectorAll) {
    return [];
  }
  const seen = new Set();
  const texts = [];
  for (const selector of selectors) {
    for (const element of root.querySelectorAll(selector)) {
      if (seen.has(element) || !isVisibleElement(element)) {
        continue;
      }
      seen.add(element);
      const text = elementText(element);
      if (text) {
        texts.push(text);
      }
    }
  }
  return texts;
}

function collectSteamCheckoutFacts(document, target) {
  const roots = checkoutRoot(document);
  const root = roots.length === 1 ? roots[0] : null;
  const rootText = elementText(root);
  const lineItems = root ? outermostElements(visibleElements(root, [
    '.cart_item',
    '.cart_item_row',
    '.checkout_cart_item',
    '[data-subid]',
    '[class*="cart_item"]',
  ])) : [];
  const targetTitle = normalizeTitle(target?.title);
  const targetAppId = normalizeAppId(target?.appid ?? target?.appId);
  const lineItemMatched = lineItems.some((item) => {
    const itemText = normalizeTitle(elementText(item));
    const itemUrl = item.querySelector?.('a[href*="/app/"]')?.getAttribute?.('href') || '';
    const itemAppId = normalizeSteamProductUrl(itemUrl)?.match(/\/app\/(\d+)/)?.[1];
    return itemAppId === targetAppId || (targetTitle && itemText.includes(targetTitle));
  });
  const totalTexts = collectVisibleTexts(root, [
    '.cart_total',
    '.order_total',
    '.checkout_total',
    '.price_total',
    '[class*="cart_total"]',
    '[class*="order_total"]',
  ]);
  const totalValues = totalTexts.map((text) => parseSteamMoney(text, '')).filter(Boolean);
  const submitButtons = visibleElements(root, ['button', 'a', '[role="button"]', 'input[type="submit"]'])
    .map((element) => ({
      element,
      label: normalizeText(elementText(element) || element.getAttribute?.('aria-label') || element.getAttribute?.('value')),
      disabled: Boolean(element.disabled || element.getAttribute?.('aria-disabled') === 'true'),
    }))
    .filter((button) => /(?:purchase|buy|continue|checkout|购买|继续|结算|提交订单)/i.test(button.label));
  const blockers = [];
  if (CHECKOUT_BLOCKER.test(rootText)) {
    blockers.push('Steam 结算页存在地区或年龄限制');
  }
  if (visibleElements(root, ['#captcha', '[class*="captcha"]', 'iframe[src*="captcha"]']).length > 0) {
    blockers.push('Steam 结算页存在验证码或安全检查');
  }
  if (visibleElements(root, ['input[name*="card" i]', 'input[name*="payment" i]', '[class*="payment_method"]', '#payment_info']).length > 0) {
    blockers.push('Steam 结算页要求付款信息');
  }
  return {
    checkoutRootCount: roots.length,
    lineItemCount: lineItems.length,
    lineItemMatched,
    totalTexts,
    totalValues,
    submitButtons,
    blockers,
  };
}

function evaluateSteamCheckoutFacts(facts) {
  if (!facts || facts.checkoutRootCount !== 1) {
    return { safe: false, reason: 'Steam 结算区域不是唯一可识别区域' };
  }
  if (facts.lineItemCount !== 1 || facts.lineItemMatched !== true) {
    return { safe: false, reason: 'Steam 结算商品不是唯一项目或与当前游戏不匹配' };
  }
  if (facts.totalValues?.length !== 1 || facts.totalValues[0].minor !== 0) {
    return { safe: false, reason: 'Steam 订单合计不是唯一且明确的零价' };
  }
  if (Array.isArray(facts.blockers) && facts.blockers.length > 0) {
    return { safe: false, reason: facts.blockers.join('；') };
  }
  const enabledSubmitButtons = (facts.submitButtons || []).filter((button) => !button.disabled);
  if (enabledSubmitButtons.length !== 1) {
    return { safe: false, reason: 'Steam 结算页没有唯一可用的继续或提交按钮' };
  }
  return { safe: true, reason: 'Steam 结算页商品匹配且订单合计明确为零' };
}

function waitForOwnershipConfirmation(target, timeoutMs = 30000) {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      const facts = getSteamProductFacts(document, target);
      if (facts.ownershipState === 'owned') {
        resolve(true);
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(check, 500);
    };
    check();
  });
}

function readStoredValue(key, fallback = null) {
  try {
    if (typeof GM_getValue === 'function') {
      return GM_getValue(key, fallback);
    }
  } catch (error) {
    console.warn('[SteamFreeGameClaim] 读取油猴状态失败', error);
  }
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch (error) {
    console.warn('[SteamFreeGameClaim] 读取本地状态失败', error);
    return fallback;
  }
}

function writeStoredValue(key, value) {
  try {
    if (typeof GM_setValue === 'function') {
      GM_setValue(key, value);
      return;
    }
  } catch (error) {
    console.warn('[SteamFreeGameClaim] 写入油猴状态失败', error);
  }
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn('[SteamFreeGameClaim] 写入本地状态失败', error);
  }
}

function deleteStoredValue(key) {
  try {
    if (typeof GM_deleteValue === 'function') {
      GM_deleteValue(key);
    }
  } catch (error) {
    console.warn('[SteamFreeGameClaim] 清除油猴状态失败', error);
  }
  try {
    window.localStorage.removeItem(key);
  } catch (error) {
    console.warn('[SteamFreeGameClaim] 清除本地状态失败', error);
  }
}

function notifyUser(title, text) {
  const message = normalizeText(text);
  if (typeof GM_notification === 'function') {
    GM_notification({ title, text: message, timeout: 8000 });
  } else {
    console.info(`[SteamFreeGameClaim] ${title}: ${message}`);
  }
}

function runCurrentItem(run) {
  return run?.queue?.[run.index] || null;
}

function updateRunPhase(run, phase, reason, now = Date.now()) {
  return {
    ...run,
    phase,
    reason: normalizeText(reason) || run.reason,
    updatedAt: now,
  };
}

function saveRun(run) {
  if (run) {
    writeStoredValue(RUN_STORAGE_KEY, run);
  }
  return run;
}

function loadRun() {
  const run = readStoredValue(RUN_STORAGE_KEY, null);
  return run && typeof run === 'object' ? run : null;
}

function currentSteamAppId() {
  return normalizeAppId(window.location?.href);
}

function isSteamCheckoutPage() {
  const pathname = window.location?.pathname || '';
  return /^\/(?:cart|checkout)(?:\/|$)/i.test(pathname);
}

function isSteamPostClaimPage() {
  return POST_CLAIM_PAGE_PATH.test(window.location?.pathname || '');
}

function steamSuccessText() {
  if (!isSteamPostClaimPage()) {
    return '';
  }
  const confirmationText = visibleElements(document, SUCCESS_CONFIRMATION_SELECTORS)
    .map(elementText)
    .join(' ');
  return normalizeText(confirmationText || document.body?.innerText || document.body?.textContent || '');
}

function hasSteamSuccessSignal() {
  return /(?:transaction[^.\n]*(?:complete|successful)|purchase[^.\n]*(?:complete|successful)|order[^.\n]*(?:complete|successful)|successfully\s+added[^.\n]*(?:account|library)|added\s+to\s+(?:your\s+)?(?:steam\s+)?(?:account|library)|已成功(?:购买|添加到(?:库|您的?(?:账户|帐户)))|(?:购买|订单|交易)(?:已)?(?:成功|完成))/i.test(steamSuccessText());
}

let statusPanel = null;
let monitorTimer = null;
let processTimer = null;

function ensureStatusPanel() {
  if (!document.body) {
    return null;
  }
  if (statusPanel?.host?.isConnected) {
    return statusPanel;
  }
  const host = document.createElement('div');
  host.id = UI_HOST_ID;
  host.style.position = 'fixed';
  host.style.right = '16px';
  host.style.bottom = '16px';
  host.style.zIndex = '2147483647';
  const root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    .panel { width: 320px; box-sizing: border-box; padding: 12px; border: 1px solid #4b5563; border-radius: 8px; background: #111827; color: #f9fafb; font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.35); }
    .title { font-weight: 700; margin-bottom: 6px; }
    .line { margin: 3px 0; word-break: break-word; }
    .muted { color: #cbd5e1; }
    button { margin-top: 8px; padding: 5px 10px; border: 0; border-radius: 5px; background: #dc2626; color: white; cursor: pointer; }
  `;
  const panel = document.createElement('div');
  panel.className = 'panel';
  const title = document.createElement('div');
  title.className = 'title';
  title.textContent = `Steam 限免领取助手 v${SCRIPT_VERSION}`;
  const mode = document.createElement('div');
  const current = document.createElement('div');
  const progress = document.createElement('div');
  const phase = document.createElement('div');
  const reason = document.createElement('div');
  reason.className = 'line muted';
  const stop = document.createElement('button');
  stop.type = 'button';
  stop.textContent = '停止当前任务';
  stop.addEventListener('click', () => cancelRun('用户点击页面停止按钮', false));
  panel.append(title, mode, current, progress, phase, reason, stop);
  root.append(style, panel);
  document.body.appendChild(host);
  statusPanel = { host, mode, current, progress, phase, reason, stop };
  return statusPanel;
}

function updateStatusPanel(run, extraReason = '') {
  const panel = ensureStatusPanel();
  if (!panel) {
    return;
  }
  if (!run) {
    panel.mode.textContent = '模式：未启动';
    panel.current.textContent = '当前：无任务';
    panel.progress.textContent = '进度：-';
    panel.phase.textContent = '阶段：等待用户操作';
    panel.reason.textContent = normalizeText(extraReason) || '只读取 Steam 官方商店，不自动领取';
    panel.stop.style.display = 'none';
    return;
  }
  const item = runCurrentItem(run);
  panel.mode.textContent = `模式：${run.mode === 'claim' ? '检查并领取' : '仅检查'}`;
  panel.current.textContent = `当前：${item?.title || '无'}`;
  panel.progress.textContent = `进度：${Math.min(run.index, run.queue.length)}/${run.queue.length}`;
  panel.phase.textContent = `阶段：${run.phase}`;
  panel.reason.textContent = normalizeText(extraReason) || run.reason || '';
  panel.stop.style.display = ['finished', 'cancelled', 'manual-review', 'error'].includes(run.phase) ? 'none' : 'inline-block';
}

function stopProcessingTimer() {
  if (processTimer !== null) {
    clearTimeout(processTimer);
    processTimer = null;
  }
}

function setRunManualReview(run, reason) {
  const next = updateRunPhase(run, 'manual-review', reason);
  saveRun(next);
  updateStatusPanel(next);
  notifyUser('Steam 领取已暂停', next.reason);
  return next;
}

function finishRun(run) {
  const claimed = run.results.filter((item) => item.state === 'claimed').length;
  const owned = run.results.filter((item) => item.state === 'owned').length;
  const claimable = run.results.filter((item) => item.state === 'claimable').length;
  const message = `任务完成：已领取 ${claimed}，已拥有 ${owned}，可人工领取 ${claimable}，共处理 ${run.results.length} 项`;
  const next = { ...run, phase: 'finished', reason: message, updatedAt: Date.now() };
  saveRun(next);
  updateStatusPanel(next);
  notifyUser('Steam 限免检查完成', message);
  return next;
}

function scheduleProcess(runId, delay = 500) {
  stopProcessingTimer();
  processTimer = setTimeout(() => {
    processTimer = null;
    processRun(runId);
  }, delay);
}

function advanceAndContinue(run, state, reason) {
  const next = advanceRun(run, state, reason);
  saveRun(next);
  updateStatusPanel(next);
  if (next.phase === 'finished') {
    finishRun(next);
    return next;
  }
  scheduleProcess(next.id, 300);
  return next;
}

function navigateToCurrentProduct(run) {
  const item = runCurrentItem(run);
  if (!item?.url) {
    setRunManualReview(run, '当前队列项目没有有效的 Steam 官方商品链接');
    return;
  }
  saveRun({ ...run, reason: `正在打开 Steam 商品页：${item.title}`, updatedAt: Date.now() });
  window.location.assign(item.url);
}

function beginSteamSubmission(run, phase, reason) {
  const next = {
    ...run,
    phase,
    submitStartedAt: Date.now(),
    reason,
    updatedAt: Date.now(),
  };
  saveRun(next);
  updateStatusPanel(next);
  return next;
}

async function processProductPage(run) {
  const item = runCurrentItem(run);
  const action = classifyClaimAction(document, item);
  updateStatusPanel(run, action.reason);

  if (action.state === 'owned') {
    advanceAndContinue(run, 'owned', action.reason);
    return;
  }
  if (run.mode === 'check') {
    if (action.state === 'claimable' || action.state === 'cart') {
      advanceAndContinue(run, 'claimable', action.reason);
    } else {
      setRunManualReview(run, action.reason);
    }
    return;
  }
  if (action.state === 'claimable' && action.button) {
    const next = beginSteamSubmission(run, 'awaiting-ownership', '已确认唯一 Steam 免费入库按钮，正在提交');
    try {
      action.button.click();
    } catch (error) {
      setRunManualReview(next, `Steam 免费入库按钮点击失败：${error?.message || '未知原因'}`);
      return;
    }
    scheduleProcess(next.id, 500);
    return;
  }
  if (action.state === 'cart' && action.button) {
    const next = beginSteamSubmission(run, 'checkout', '已进入 Steam 购物车，等待零价订单核验');
    try {
      action.button.click();
    } catch (error) {
      setRunManualReview(next, `Steam 购物车按钮点击失败：${error?.message || '未知原因'}`);
      return;
    }
    scheduleProcess(next.id, 800);
    return;
  }
  setRunManualReview(run, action.reason);
}

function processCheckoutPage(run) {
  const item = runCurrentItem(run);
  const facts = collectSteamCheckoutFacts(document, item);
  const verdict = evaluateSteamCheckoutFacts(facts);
  updateStatusPanel(run, verdict.reason);
  if (!verdict.safe) {
    setRunManualReview(run, verdict.reason);
    return;
  }
  const submit = facts.submitButtons.find((button) => !button.disabled);
  if (!submit?.element) {
    setRunManualReview(run, 'Steam 结算页没有可用提交按钮');
    return;
  }
  const next = beginSteamSubmission(run, 'awaiting-ownership', '已确认 Steam 订单合计为零，正在提交');
  try {
    submit.element.click();
  } catch (error) {
    setRunManualReview(next, `Steam 结算提交按钮点击失败：${error?.message || '未知原因'}`);
    return;
  }
  scheduleProcess(next.id, 800);
}

function processAwaitingOwnership(run) {
  const item = runCurrentItem(run);
  if (hasSteamSuccessSignal() && currentSteamAppId() !== item.appid) {
    window.location.assign(item.url);
    return;
  }
  if (currentSteamAppId() !== item.appid) {
    if (Date.now() - (run.submitStartedAt || 0) > 30000) {
      setRunManualReview(run, 'Steam 已提交但当前页面无法确认商品是否入库');
      return;
    }
    scheduleProcess(run.id, 1000);
    return;
  }
  const facts = getSteamProductFacts(document, item);
  if (facts.ownershipState === 'owned' || hasSteamSuccessSignal()) {
    advanceAndContinue(run, 'claimed', 'Steam 页面已确认游戏进入账户');
    return;
  }
  if (Date.now() - (run.submitStartedAt || 0) > 30000) {
    setRunManualReview(run, 'Steam 提交后 30 秒内没有明确的已入库状态');
    return;
  }
  scheduleProcess(run.id, 500);
}

function processRun(runId) {
  const run = loadRun();
  if (!run || run.id !== runId) {
    return;
  }
  if (run.phase === 'finished') {
    updateStatusPanel(run);
    return;
  }
  if (run.phase === 'discovering') {
    setRunManualReview(run, 'Steam 官方搜索任务在页面刷新时中断，请重新启动检查');
    return;
  }
  if (isRunExpired(run)) {
    setRunManualReview(run, 'Steam 任务超过两小时有效期，已停止');
    return;
  }
  if (!canContinueRun(run) && run.phase !== 'awaiting-ownership' && run.phase !== 'checkout') {
    return;
  }
  const item = runCurrentItem(run);
  if (!item) {
    finishRun(run);
    return;
  }
  updateStatusPanel(run);
  if (run.phase === 'product') {
    if (currentSteamAppId() !== item.appid) {
      navigateToCurrentProduct(run);
      return;
    }
    processProductPage(run);
    return;
  }
  if (run.phase === 'checkout') {
    if (!isSteamCheckoutPage()) {
      if (Date.now() - run.updatedAt < 10000) {
        scheduleProcess(run.id, 500);
      } else {
        setRunManualReview(run, 'Steam 购物车流程未进入可识别的官方结算页面');
      }
      return;
    }
    processCheckoutPage(run);
    return;
  }
  if (run.phase === 'awaiting-ownership') {
    processAwaitingOwnership(run);
  }
}

function startCurrentProductRun(mode) {
  const existing = loadRun();
  if (existing && (canContinueRun(existing) || ['checkout', 'awaiting-ownership'].includes(existing.phase))) {
    notifyUser('Steam 任务仍在运行', '请先停止当前任务，再启动新的检查。');
    updateStatusPanel(existing);
    return null;
  }
  const result = buildCurrentProductCandidate(document);
  if (!result.candidate) {
    updateStatusPanel(null, result.reason);
    notifyUser('当前 Steam 商品未通过限免核验', result.reason);
    return null;
  }
  const run = createRun(mode, [result.candidate]);
  saveRun(run);
  updateStatusPanel(run, result.reason);
  notifyUser('当前 Steam 商品已通过初筛', result.candidate.title);
  processRun(run.id);
  return run;
}

async function startRun(mode) {
  const existing = loadRun();
  if (existing && (canContinueRun(existing) || ['checkout', 'awaiting-ownership'].includes(existing.phase))) {
    notifyUser('Steam 任务仍在运行', '请先停止当前任务，再启动新的检查。');
    updateStatusPanel(existing);
    return;
  }
  const pending = {
    version: 1,
    id: createRunId(Date.now()),
    mode: mode === 'claim' ? 'claim' : 'check',
    queue: [],
    index: 0,
    phase: 'discovering',
    results: [],
    cancelled: false,
    reason: '正在读取 Steam 官方搜索页和折扣与活动页',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    submitStartedAt: null,
  };
  saveRun(pending);
  updateStatusPanel(pending);
  try {
    const discovered = await fetchOfficialSteamPromotions();
    const run = { ...createRun(pending.mode, discovered.candidates), id: pending.id };
    saveRun(run);
    const sourceWarning = discovered.sourceErrors?.length > 0
      ? `；官方入口提示：${discovered.sourceErrors.join('；')}`
      : '';
    updateStatusPanel(run, `Steam 官方入口发现 ${run.queue.length} 个符合条件的项目${sourceWarning}`);
    notifyUser('Steam 官方限免已更新', `发现 ${run.queue.length} 个原价大于零且 -100% 的游戏`);
    if (run.phase === 'finished') {
      finishRun(run);
    } else {
      processRun(run.id);
    }
  } catch (error) {
    const failed = updateRunPhase(pending, 'error', error?.message || '读取 Steam 官方搜索页失败');
    saveRun(failed);
    updateStatusPanel(failed);
    notifyUser('Steam 官方搜索失败', failed.reason);
  }
}

function cancelRun(reason = '用户手动停止', clear = false) {
  stopProcessingTimer();
  const run = loadRun();
  if (run) {
    const cancelled = markRunCancelled(run, reason);
    saveRun(cancelled);
    updateStatusPanel(cancelled);
  }
  if (clear) {
    deleteStoredValue(RUN_STORAGE_KEY);
    updateStatusPanel(null, '当前任务已停止并清除');
  }
  notifyUser('Steam 任务已停止', reason);
}

function monitorFingerprint(candidate) {
  return `${candidate.appid}:${candidate.originalMinor}:${candidate.finalMinor}:${candidate.discountPercent}`;
}

function loadMonitorState() {
  const state = readStoredValue(MONITOR_STORAGE_KEY, null);
  if (!state || typeof state !== 'object') {
    return { enabled: false, intervalMs: MONITOR_INTERVAL_MS, lastPollAt: null, knownOffers: {}, lastError: '', lastWarning: '' };
  }
  return {
    enabled: Boolean(state.enabled),
    intervalMs: MONITOR_INTERVAL_MS,
    lastPollAt: state.lastPollAt || null,
    knownOffers: state.knownOffers && typeof state.knownOffers === 'object' ? state.knownOffers : {},
    lastError: normalizeText(state.lastError),
    lastWarning: normalizeText(state.lastWarning),
  };
}

function saveMonitorState(state) {
  writeStoredValue(MONITOR_STORAGE_KEY, state);
  return state;
}

async function pollOfficialSteamPromotions() {
  const state = loadMonitorState();
  try {
    const discovered = await fetchOfficialSteamPromotions();
    const now = Date.now();
    const latestState = loadMonitorState();
    const knownOffers = { ...latestState.knownOffers };
    const newCandidates = [];
    for (const candidate of discovered.candidates) {
      const fingerprint = monitorFingerprint(candidate);
      if (!knownOffers[fingerprint]) {
        newCandidates.push(candidate);
      }
      knownOffers[fingerprint] = now;
    }
    const cutoff = now - 14 * 24 * 60 * 60 * 1000;
    for (const [fingerprint, seenAt] of Object.entries(knownOffers)) {
      if (!Number.isFinite(seenAt) || seenAt < cutoff) {
        delete knownOffers[fingerprint];
      }
    }
    const next = saveMonitorState({
      ...latestState,
      lastPollAt: now,
      knownOffers,
      lastError: '',
      lastWarning: (discovered.sourceErrors || []).join('；'),
    });
    if (newCandidates.length > 0 && next.enabled) {
      notifyUser('发现 Steam 官方限免', newCandidates.map((item) => item.title).join('、'));
    }
    return { ...discovered, newCandidates, monitor: next };
  } catch (error) {
    const latestState = loadMonitorState();
    const next = saveMonitorState({ ...latestState, lastPollAt: Date.now(), lastError: error?.message || '读取官方 Steam 搜索页失败' });
    if (next.enabled) {
      notifyUser('Steam 限免监控失败', next.lastError);
    }
    return { candidates: [], newCandidates: [], monitor: next, error: next.lastError };
  }
}

function scheduleMonitor() {
  if (monitorTimer !== null) {
    clearTimeout(monitorTimer);
    monitorTimer = null;
  }
  const state = loadMonitorState();
  if (!state.enabled) {
    return;
  }
  monitorTimer = setTimeout(async () => {
    monitorTimer = null;
    await pollOfficialSteamPromotions();
    scheduleMonitor();
  }, state.intervalMs);
}

function startMonitor() {
  const state = saveMonitorState({ ...loadMonitorState(), enabled: true, lastError: '' });
  notifyUser('Steam 官方限免监控已开启', '仅在当前 Steam 商店页面打开期间轮询官方搜索页和折扣与活动页。');
  pollOfficialSteamPromotions();
  scheduleMonitor();
  return state;
}

function stopMonitor() {
  if (monitorTimer !== null) {
    clearTimeout(monitorTimer);
    monitorTimer = null;
  }
  const state = saveMonitorState({ ...loadMonitorState(), enabled: false });
  notifyUser('Steam 官方限免监控已停止', '不会再读取 Steam 官方搜索页和折扣与活动页。');
  return state;
}

function registerSteamMenu() {
  if (typeof GM_registerMenuCommand !== 'function') {
    return;
  }
  GM_registerMenuCommand('仅检查 Steam 官方限免', () => startRun('check'));
  GM_registerMenuCommand('检查并领取 Steam 官方限免', () => startRun('claim'));
  GM_registerMenuCommand('仅检查当前 Steam 商品页', () => startCurrentProductRun('check'));
  GM_registerMenuCommand('检查并领取当前 Steam 商品页限免', () => startCurrentProductRun('claim'));
  GM_registerMenuCommand('开始监控 Steam 官方限免', () => startMonitor());
  GM_registerMenuCommand('停止监控 Steam 官方限免', () => stopMonitor());
  GM_registerMenuCommand('查看 Steam 当前状态', () => updateStatusPanel(loadRun()));
  GM_registerMenuCommand('停止并清除 Steam 当前任务', () => cancelRun('用户从油猴菜单手动停止', true));
}

function resumeSteamRun() {
  const run = loadRun();
  if (!run) {
    updateStatusPanel(null);
    return;
  }
  if (run.phase === 'discovering') {
    setRunManualReview(run, 'Steam 官方搜索任务在页面刷新时中断，请重新启动');
    return;
  }
  updateStatusPanel(run);
  if (canContinueRun(run) || ['checkout', 'awaiting-ownership'].includes(run.phase)) {
    processRun(run.id);
  }
}

function initializeSteamUserscript() {
  if (typeof window === 'undefined' || !window.document) {
    return;
  }
  const initialize = () => {
    ensureStatusPanel();
    registerSteamMenu();
    resumeSteamRun();
    if (loadMonitorState().enabled) {
      pollOfficialSteamPromotions();
      scheduleMonitor();
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
}

const exported = {
  STEAM_ORIGIN,
  SCRIPT_VERSION,
  STEAM_SEARCH_URL,
  STEAM_SPECIALS_URL,
  parseSteamMoney,
  parseDiscountPercent,
  normalizeSteamProductUrl,
  mapSteamSearchRows,
  filterLimitedFreeCandidates,
  dedupeCandidates,
  isConfirmedLimitedFreeProduct,
  steamProductSignalsToFacts,
  parseSteamSearchDocument,
  parseSteamSpecialsDocument,
  getSteamProductFacts,
  buildCurrentProductCandidate,
  classifyClaimAction,
  collectSteamCheckoutFacts,
  evaluateSteamCheckoutFacts,
  waitForOwnershipConfirmation,
  createRun,
  isRunExpired,
  canContinueRun,
  advanceRun,
  markRunCancelled,
  buildSteamSearchPageUrl,
  fetchOfficialSteamSearchPromotions,
  fetchOfficialSteamSpecials,
  fetchOfficialSteamPromotions,
  startCurrentProductRun,
  startRun,
  cancelRun,
  startMonitor,
  stopMonitor,
  pollOfficialSteamPromotions,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = exported;
} else {
  initializeSteamUserscript();
}
