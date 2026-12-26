// Точка входу: збирає модулі разом і запускає ігровий цикл.
import { CONFIG, OPTIONS } from './config.js';
import { createClock, spendHours, weeksLeft, hoursToNextWeek, isTimeOver } from './time.js';
import { createRenderer } from './render.js';
import { createMapFromRows, terrainAt, cityAt, reveal, updateCoasts } from './map.js';
import { TEST_MAP } from './maps/test-map.js';
import { BUILD } from './version.js';
import { startStats } from './stats.js';
import { createHero, tryMove, updateHero, isMoving, heroDrawPos } from './hero.js';
import { createCamera, updateCamera } from './camera.js';
import { createInput } from './input.js';
import { createUI } from './ui.js';
import { dwellingAt, discoverDwellings, troopName, weeklyRefill } from './dwellings.js';
import { createEconomy, settleWeek, formatMoney } from './economy.js';
import { chestAt, initChests, tickChests, openChest, freeTiles } from './chests.js';
import { scrollAt, initScrolls, tickScrolls, readScroll } from './scrolls.js';
import {
  enemyAt, placeEnemies, refillEnemies, describeArmy, refuseBattle, moveChasers, armyLoadOf,
} from './enemies.js';
import { createBattle, survivors } from './battle/engine.js';
import { createBattleView, ANIM_SPEEDS, getAnimSpeed, setAnimSpeed } from './battle/view.js';
import { estimateOdds, oddsWord } from './battle/odds.js';
import { applyOutcome } from './battle/outcome.js';
import { TROOP_BY_ID } from './troops.js';
import { hire, dismiss, toggleBattle, fillBattle, authorityCap, leaveInCastle, takeFromCastle } from './army.js';
import { shipOption, rentOrCallShip, returnShip, localShip, pierOf } from './ship.js';
import { CONTINENTS, DARK_INDEX, continentOf } from './continents.js';
import { oldMapComplete, unlockDark, recordVictory, buildVictoryView } from './finale.js';
import { VILLAIN_BY_ID, MAP_PIECES, castleAt, castleOf, placeCastles, fixCastleFootprint, offeredContracts, villainReward, garrisonOf, tickCastles, occupantArmy } from './villains.js';
import { teleportAt, partnerOf, placeTeleports } from './teleports.js';
import { createWorld, completeWorld, createContinent, enterContinent, randomSpot, portsOf } from './world.js';
import { SPELLS, SPELL_BY_ID, emptySpells, castHurricane, castAttention, buySpell, enemiesInRadius, attentionTurns } from './spells.js';
import { wizardAt, tickWizards, removeWizard, goodGifts, applyGift, badCurse, doubleWorkers } from './wizards.js';
import { buildTroopView } from './troop-view.js';
import { buildHireView, buildArmyView, buildCityView, buildBuildView, buildMarketView, buildGarrisonView } from './screens.js';
import { GOOD_BY_ID, emptyCargo, initMarkets, tickMarkets, buy, sell } from './trade.js';
import {
  WORKERS, WORKER_BY_ID, emptyWorkers, initCityWorkers, weeklyWorkers, hireWorkers, jobAt, doJob,
} from './workers.js';
import {
  SLOTS, saveToSlot, readSlot, deserialize, exportToFile, importFromFile, describeSave,
} from './save.js';

// ?map=test — перший континент з ручної тестової карти (для перевірок).
const TEST_MODE = new URLSearchParams(location.search).get('map') === 'test';

const canvas = document.getElementById('game');
const hud = document.getElementById('hud');
const clockEl = document.getElementById('clock');
document.getElementById('build-tag').textContent = BUILD; // тимчасово: номер коміту на екрані
startStats();

// Увесь стан гри в одному об'єкті — його й зберігаємо (див. save.js).
// economy — гроші й зарплата; army — найняті загони [{ troop, count }].
const state = { world: null, map: null, hero: null, camera: createCamera(), clock: null, economy: null, army: [], workers: emptyWorkers(), ship: null, cargo: emptyCargo(), spells: emptySpells(), contract: null, siege: false, victory: null };

// Для налагодження з консолі браузера: game.hero, game.map …
window.game = state;

const renderer = createRenderer(canvas);
const ui = createUI();
const battleView = createBattleView();
const input = createInput(canvas, document.getElementById('dpad'), {
  getTileSize: () => renderer.view.tile,
  // Герой завжди в центрі вікна огляду.
  getHeroScreenCenter: () => ({
    x: renderer.view.ox + renderer.view.size / 2,
    y: renderer.view.oy + renderer.view.size / 2,
  }),
});
input.onConfirm((code) => {
  if (battleView.isActive()) return; // під час бою — лише кнопки бою
  if (ui.isOpen()) ui.close();
  else if (overviewOpen && code === 'Escape') toggleOverview(false);
  else if (code === 'Escape') openMenu();
});

// --- Огляд усієї карти (M або кнопка «Карта») ---
let overviewOpen = false;
const mapBtns = document.querySelectorAll('.map-toggle'); // у хрестику (сенсор) і серед верхніх кнопок (ПК)
function toggleOverview(open = !overviewOpen) {
  if (ui.isOpen()) return;
  overviewOpen = open;
  input.setEnabled(!open);
  mapBtns.forEach((b) => b.classList.toggle('active', open));
  hud.hidden = open;
  document.body.classList.toggle('overview', open); // кнопки вгорі стискаються, щоб карта була більшою
}
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || battleView.isActive()) return;
  if (e.code === 'KeyM' && !e.repeat) { e.preventDefault(); toggleOverview(); }
  if (e.code === 'KeyI' && !e.repeat) { e.preventDefault(); openArmy(); }
  if (e.code === 'KeyE' && !e.repeat) { e.preventDefault(); endWeek(); }
  if (e.code === 'KeyB' && !e.repeat) { e.preventDefault(); openBuild(); }
  if (e.code === 'KeyK' && !e.repeat) { e.preventDefault(); openSpells(); }
});
mapBtns.forEach((b) => b.addEventListener('click', () => toggleOverview()));
canvas.addEventListener('pointerdown', () => { if (overviewOpen) toggleOverview(false); });

function enterCity(city) {
  input.setEnabled(false);
  const opt = shipOption(state, city);
  const shipText = {
    none: 'Місто не біля води — кораблів тут немає.',
    rent: '',
    here: 'Ваш корабель стоїть біля причалу.',
    call: '',
  }[opt];
  const shipBtn = (opt === 'rent' || opt === 'call') ? [{
    label: opt === 'rent' ? 'Орендувати корабель' : 'Повернути корабель до причалу',
    note: `${formatMoney(OPTIONS.shipPrice)} грошинок`,
    disabled: state.economy.gold < OPTIONS.shipPrice,
    onClick() {
      rentOrCallShip(state, city);
      spendTime(OPTIONS.stepHours); // дія, забирає годину
      autosaveSoon();
      ui.toast(opt === 'rent' ? 'Корабель чекає біля причалу' : 'Корабель повернули до причалу');
      ui.replaceClose();
      enterCity(city);
    },
  }] : [];
  // Корабель біля причалу — можна відплисти на інший континент (потрібна його карта).
  if (opt === 'here') shipBtn.push({
    label: 'Відплисти на інший континент',
    note: `плавання триває ${OPTIONS.voyageHours / 24} доби; потрібна карта континенту`,
    onClick() { ui.replaceClose(); openVoyage(city); },
  });
  // Здати корабель можна в будь-якому місті біля води, навіть якщо корабель стоїть далеко.
  if (opt === 'here' || opt === 'call') shipBtn.push({
    label: 'Здати корабель',
    note: `повернуть ${formatMoney(OPTIONS.shipRefund)} грошинок`,
    onClick() {
      returnShip(state);
      spendTime(OPTIONS.stepHours);
      autosaveSoon();
      ui.toast('Корабель здано');
      ui.replaceClose();
      enterCity(city);
    },
  });
  ui.open({
    heading: city.name,
    text: shipText,
    buttons: [
      { label: 'Ринок', note: 'купити й продати товари', onClick() { ui.replaceClose(); openMarket(city); } },
      { label: 'Робітники', note: 'найм для будівництва', onClick() { ui.replaceClose(); openWorkers(city); } },
      { label: 'Чари', note: 'купити закляття', onClick() { ui.replaceClose(); openSpellShop(city); } },
      { label: 'Контракти', note: state.contract === null ? 'полювання на лиходіїв' : `зараз: ${VILLAIN_BY_ID[state.contract].name}`,
        onClick() { ui.replaceClose(); openContracts(city); } },
      { label: state.siege ? 'Облогова зброя (є)' : `Облогова зброя — ${formatMoney(OPTIONS.siegePrice)}`,
        note: 'потрібна для штурму замку; пропадає після невдалого штурму',
        disabled: state.siege || state.economy.gold < OPTIONS.siegePrice,
        onClick() {
          state.economy.gold -= OPTIONS.siegePrice; state.siege = true;
          updateClock(); autosaveSoon(); ui.toast('Облогову зброю куплено');
          ui.replaceClose(); enterCity(city);
        } },
      ...shipBtn,
    ],
    closeLabel: 'Вийти з міста',
  }, afterAction);
}

// --- Контракти на лиходіїв ---
function contractText() {
  const lines = [`Частин старої карти: ${state.hero.pieces.length} з ${MAP_PIECES}.`];
  if (oldMapComplete(state.hero)) lines.push(state.victory ? 'Темний замок узято.' : 'Стара карта зібрана: пливіть на Темний континент. Контракт на його володаря не потрібен.');
  if (state.contract === null) lines.push('Контракту немає.');
  else {
    const v = VILLAIN_BY_ID[state.contract], where = castleOf(state.world, v.id);
    lines.push(`Контракт: ${v.name} — нагорода ${formatMoney(villainReward(v))}.`,
      `Замок: «${CONTINENTS[where.continent].name}», клітинка (${where.castle.x}, ${where.castle.y}) — позначено на карті.`);
  }
  lines.push(`Облогова зброя: ${state.siege ? 'є' : 'немає'}.`);
  return lines.join('\n');
}

function openContracts(city) {
  const offers = state.contract === null ? offeredContracts(state) : [];
  ui.open({
    heading: 'Контракти',
    text: contractText() + (state.contract === null && !offers.length ? '\nНа цьому континенті лиходіїв більше немає.' : ''),
    buttons: state.contract !== null ? [{
      label: 'Відмовитися від контракту',
      onClick() { state.contract = null; autosaveSoon(); ui.replaceClose(); openContracts(city); },
    }] : offers.map((v) => ({
      label: `${v.name} — ${formatMoney(villainReward(v))}`,
      note: 'взяти контракт (одночасно лише один)',
      onClick() {
        state.contract = v.id; autosaveSoon();
        ui.toast(`Контракт на лиходія: ${v.name}`);
        ui.replaceClose(); openContracts(city);
      },
    })),
    closeLabel: 'Назад',
  }, () => enterCity(city));
}

// Герой підійшов до замку.
function meetCastle(castle) {
  input.setEnabled(false);
  const v = VILLAIN_BY_ID[castle.villain];
  const mine = state.army.filter((u) => u.inBattle && u.count > 0);
  if (castle.captured && castle.occupied) {
    const lines = [`Ваш замок, що стояв без гарнізону, зайняли розбійники.`, `Їхнє військо: ${describeArmy(castle.army)}.`];
    let can = false;
    if (!state.siege) lines.push('Для штурму потрібна облогова зброя (купується в місті). Контракт не потрібен.');
    else if (!mine.length) lines.push('Без армії замок не відбити.');
    else { can = true; lines.push(`Ваші сили в бою: ${squadList(mine)}.`, oddsLine(castle, mine, false)); }
    ui.open({
      heading: 'Замок зайняли розбійники',
      text: lines.join('\n'),
      buttons: can ? [{ label: 'Відбити замок', onClick() { ui.replaceClose(); startBattle(castle, mine, false, castle); } }] : [],
      closeLabel: 'Відійти',
    }, resumeInput);
    return;
  }
  if (castle.captured) { openGarrison(castle); return; }
  const lines = [v.final ? `Тут править ${v.name}. Переможіть його — і темрява відступить.` : `Замок лиходія: ${v.name}.`, `Гарнізон: ${describeArmy(castle.army)}.`];
  let can = false;
  if (!v.final && state.contract !== v.id) lines.push('Без контракту на цього лиходія штурм заборонено (контракти — у містах).');
  else if (!state.siege) lines.push('Для штурму потрібна облогова зброя (купується в місті).');
  else if (!mine.length) lines.push('Без армії замок не взяти.');
  else { can = true; lines.push(`Ваші сили в бою: ${squadList(mine)}.`, oddsLine(castle, mine, false)); }
  ui.open({
    heading: v.final ? 'Темний замок' : 'Замок',
    text: lines.join('\n'),
    buttons: can ? [{ label: 'Штурмувати', onClick() { ui.replaceClose(); startBattle(castle, mine, false, castle); } }] : [],
    closeLabel: 'Відійти',
  }, resumeInput);
}

// Захоплений замок: можна лишити загони в гарнізоні або забрати їх назад (без витрат часу).
function openGarrison(castle) {
  input.setEnabled(false);
  const v = VILLAIN_BY_ID[castle.villain];
  ui.open({
    heading: v.final ? 'Темний замок (ваш)' : 'Ваш замок',
    text: `Колись тут сидів ${v.name}. Тепер замок ваш.`,
    content: buildGarrisonView(state, castle, (troop, dir) => {
      if (dir === 'leave') leaveInCastle(state.army, castle, troop); else takeFromCastle(state.army, castle, troop);
      updateHud();
      autosaveSoon();
      reopen(() => openGarrison(castle));
    }),
    closeLabel: 'Вийти із замку',
  }, resumeInput);
}

// Кнопки континентів для вікон переходу. Номер — сталий порядковий номер континенту у світі (не залежить від того,
// які карти зібрано); цифрою його й обирають. Поточний континент — у переліку, але недоступний.
function continentButtons(indexes, go, noteOf = () => '') {
  return indexes.map((i) => {
    const current = i === state.world.current;
    return {
      number: i + 1,
      label: CONTINENTS[i].name,
      note: current ? 'ви зараз тут' : noteOf(i),
      current,
      disabled: current || !state.hero.maps.includes(i),
      onClick() { ui.replaceClose(); go(i); },
    };
  });
}

// Плавання до іншого континенту: корабель припливає до порту там, герой — у місті.
function openVoyage(city) {
  ui.open({
    heading: 'Куди пливемо?',
    text: `Карти континентів: ${state.hero.maps.length} з ${CONTINENTS.length}. Нові карти трапляються в сувоях і в доброго чарівника, а карту Темного континенту складають із частин, відібраних у лиходіїв.`,
    buttons: continentButtons(CONTINENTS.map((_, i) => i), sail, (i) => (state.hero.maps.includes(i) ? ''
      : CONTINENTS[i].dark ? `частин старої карти: ${state.hero.pieces.length} з ${MAP_PIECES}` : 'немає карти')),
    closeLabel: 'Назад',
  }, () => enterCity(city));
}

function sail(index) {
  spendTime(OPTIONS.voyageHours);
  const map = state.world.continents[index];
  const ports = portsOf(map);
  const port = ports[Math.floor(Math.random() * ports.length)];
  const pier = pierOf(port);
  enterContinent(state, index, { x: port.x, y: port.y });
  state.ship = { x: pier.x, y: pier.y, continent: index };
  afterContinentChange();
  input.setEnabled(false);
  ui.open({
    heading: map.name,
    text: `Після ${OPTIONS.voyageHours / 24} діб плавання корабель пристав до міста ${port.name} на континенті «${map.name}».`,
    closeLabel: 'Далі',
  }, afterAction);
}

// Перемальовує підвікно міста, зберігаючи прокрутку (щоб на телефоні не стрибало вгору).
function reopen(fn) {
  const box = document.querySelector('.modal-box');
  const top = box.scrollTop;
  ui.replaceClose();
  fn();
  box.scrollTop = top;
}

function openSpellShop(city) {
  input.setEnabled(false);
  ui.open({
    heading: `${city.name}: чари`,
    text: `Гроші: ${formatMoney(state.economy.gold)}. Чари одноразові; їхня сила залежить від магічної сили (${state.hero.magic}).`,
    buttons: SPELLS.map((sp) => ({
      label: `${sp.name} — ${formatMoney(sp.price)} (у вас ${state.spells[sp.id]})`,
      note: `${sp.type === 'march' ? 'на марші' : 'у бою'}: ${sp.text}`,
      disabled: state.economy.gold < sp.price,
      onClick() {
        if (buySpell(state, sp.id)) { spendTime(OPTIONS.stepHours); autosaveSoon(); ui.toast(`Куплено: ${sp.name}`); }
        reopen(() => openSpellShop(city));
      },
    })),
    closeLabel: 'Назад',
  }, () => enterCity(city));
}

// --- Чари на марші (K або кнопка «Чари») ---
function openSpells() {
  if (!canAct()) return;
  input.setEnabled(false);
  const notes = {
    hurricane: 'зносить ворогів із сусідніх клітинок',
    attention: `вороги в радіусі ${OPTIONS.attentionRadius} завмирають на ${attentionTurns(state.hero)} дій і припиняють переслідування`,
  };
  ui.open({
    heading: 'Чари',
    text: `Магічна сила: ${state.hero.magic}. Чари купуються в містах і трапляються у скринях.`,
    buttons: SPELLS.filter((sp) => sp.type === 'march').map((sp) => ({
      label: `${sp.name} (є ${state.spells[sp.id]})`,
      note: notes[sp.id] ?? sp.text,
      disabled: !state.spells[sp.id],
      onClick() { ui.replaceClose(); castMarchSpell(sp.id); },
    })),
    closeLabel: 'Закрити',
  }, resumeInput);
}

const enemyList = (list) => list.map((e) => describeArmy(e.army)).join('; ');
const squadsWord = (n) => (n === 1 ? 'ворожий загін' : `${n} ворожі загони`);

function castMarchSpell(id) {
  const sp = SPELL_BY_ID[id];
  if (!sp || !state.spells[id]) return;
  if (!enemiesInRadius(state, id).length) {
    ui.toast(`Поруч немає ворогів — чари «${sp.name}» не знадобились`); // закляття не витрачаємо
    resumeInput();
    return;
  }
  let text;
  if (id === 'hurricane') {
    const blown = castHurricane(state);
    spendTime(OPTIONS.stepHours); // чари — дія, забирає годину
    const avg = blown.reduce((a, e) => a + armyLoadOf(e.army), 0) / blown.length;
    refillEnemies(state.map, state.hero, state.army, avg); // замість знесених десь з'являються нові
    text = `Ураган зніс ${squadsWord(blown.length)}: ${enemyList(blown)}.`;
  } else {
    const frozen = castAttention(state);
    const turns = attentionTurns(state.hero);
    spendTime(OPTIONS.stepHours);
    text = `«Струнко!» — ${squadsWord(frozen.length)} завмерли на ${turns} дій і більше не переслідують вас: ${enemyList(frozen)}.`;
  }
  autosaveSoon();
  input.setEnabled(false);
  ui.open({ heading: sp.name, text, closeLabel: 'Далі' }, afterAction);
}
document.getElementById('spells-btn').addEventListener('click', openSpells);

function openWorkers(city) {
  input.setEnabled(false);
  ui.open({
    heading: `${city.name}: робітники`,
    content: buildCityView(state, city, (cart) => {
      // Гроші списуються лише тут — після підтвердження всього вибору.
      const got = Object.entries(cart).filter(([, n]) => n > 0)
        .map(([id, n]) => [id, hireWorkers(city, state.economy, state.workers, id, n)]).filter(([, n]) => n > 0);
      if (got.length) {
        spendTime(OPTIONS.stepHours); // найм — дія, забирає годину
        autosaveSoon();
        ui.toast('Найнято: ' + got.map(([id, n]) => `${WORKER_BY_ID[id].name.toLowerCase()} × ${n}`).join(', '));
      }
      reopen(() => openWorkers(city));
    }),
    closeLabel: 'Назад',
  }, () => enterCity(city));
}

function openMarket(city) {
  input.setEnabled(false);
  ui.open({
    heading: `${city.name}: ринок`,
    content: buildMarketView(state, city, (kind, id, n) => {
      const r = kind === 'buy' ? buy(state, city, id, n) : sell(state, city, id, n);
      if (r.n) {
        spendTime(OPTIONS.stepHours); // угода — дія, забирає годину
        autosaveSoon();
        const g = GOOD_BY_ID[id].name.toLowerCase();
        ui.toast(`${kind === 'buy' ? 'Куплено' : 'Продано'}: ${g} × ${formatMoney(r.n)} за ${formatMoney(r.cost)}. `
          + `Ціна ${formatMoney(r.before)} → ${formatMoney(r.after)}`);
      }
      reopen(() => openMarket(city));
    }),
    closeLabel: 'Назад',
  }, () => enterCity(city));
}

// --- Будівництво (B або кнопка «Будувати») ---
function openBuild() {
  if (!canAct()) return;
  input.setEnabled(false);
  const job = (x, y) => jobAt(state.map, x, y, state.workers, state.hero, localShip(state));
  ui.open({
    heading: 'Будівництво',
    content: buildBuildView(state, job, (dx, dy) => {
      const x = state.hero.x + dx, y = state.hero.y + dy;
      const j = job(x, y);
      ui.replaceClose();
      if (!j.to) { resumeInput(); return; }
      doJob(state.map, x, y, state.workers, j, state.hero);
      updateCoasts(state.map); // нова вода (канал) може дати місту причал
      ui.toast(`${j.worker.name}: готово (${j.worker.verb})`);
      spendTime(OPTIONS.workHours);
      revealAroundHero();
      updateHud();
      autosaveSoon();
      afterAction();
    }),
    closeLabel: 'Скасувати',
  }, resumeInput);
}
document.getElementById('build-btn').addEventListener('click', openBuild);

function takeChest(chest) {
  const r = openChest(state.map, chest, state.economy, state.hero, Math.random, state.spells, state.army);
  updateClock();
  autosaveSoon();
  input.setEnabled(false);
  // Текст будуємо лише для того, що випало: у чар немає суми, і formatMoney(undefined) кидав помилку —
  // гра лишалась без вікна з вимкненим керуванням («зависала»).
  const texts = {
    gold: () => `Усередині ${formatMoney(r.amount)} грошинок.\nГроші: ${formatMoney(r.total)}`,
    salary: () => `Усередині королівська грамота: зарплату підвищено на ${formatMoney(r.amount)}.\nТепер щотижня: ${formatMoney(r.total)}`,
    authority: () => `Усередині знак пошани: ваш авторитет зріс на ${r.amount}.\nАвторитет: ${formatMoney(r.total)}`,
    spell: () => `Усередині сувій із чарами «${r.spell?.name}».\nТаких чар у вас: ${r.total}. Скористатися — кнопка «Чари» (K).`,
  };
  ui.open({
    heading: 'Скриня зі скарбом',
    text: texts[r.kind](),
    closeLabel: 'Забрати',
  }, () => input.setEnabled(true));
}

// Пірамідка-телепорт: ступив — одразу опиняєшся біля парної (перехід — 1 год, без питань).
function useTeleport(tp) {
  const to = partnerOf(state.map, tp);
  if (!to) return;
  state.hero.x = to.x; state.hero.y = to.y; state.hero.anim = null;
  spendTime(OPTIONS.stepHours);
  ambush = null; // переслідувачі лишилися там
  afterStateChange();
  autosaveSoon();
  ui.toast(`Руна спалахнула — ви біля парної пірамідки`);
  afterAction();
}

function takeScroll(scroll) {
  const text = readScroll(state, scroll);
  updateClock();
  autosaveSoon();
  input.setEnabled(false);
  ui.open({ heading: 'Сувій', text, closeLabel: 'Далі' }, () => input.setEnabled(true));
}

// Після вікна, де минав час (найм), показуємо тижневі звіти, якщо тиждень скінчився.
const afterAction = () => showWeekReports(() => input.setEnabled(!isTimeOver(state.clock)));

// Велике зображення й характеристики війська; після закриття back() відкриває попереднє вікно (пірамідку чи армію) на тому ж місці прокрутки.
function openTroopInfo(troopId, back) {
  const t = TROOP_BY_ID[troopId], scroll = ui.getScroll();
  ui.replaceClose();
  ui.open({ heading: t.name, content: buildTroopView(t), closeLabel: 'Назад', fromTop: true, closeOnClick: true },
    () => { back(); ui.setScroll(scroll); });
}

// start — кількість у полі найму.
function enterDwelling(d, start = 1) {
  input.setEnabled(false);
  ui.open({
    heading: 'Пірамідка',
    fromTop: true,
    content: buildHireView(state, d, {
      start,
      onDetails: (n) => openTroopInfo(d.troop, () => enterDwelling(d, n)),
      onHire: (n) => {
        const cost = hire(state, d, n);
        spendTime(OPTIONS.stepHours); // найм — дія, забирає годину
        updateClock();
        autosaveSoon();
        ui.toast(`Найнято: ${troopName(d)} × ${formatMoney(n)} за ${formatMoney(cost)}`);
        ui.replaceClose();
        enterDwelling(d); // оновити вікно
      },
    }),
  }, afterAction);
}

function openArmy() {
  if (ui.isOpen()) return;
  if (overviewOpen) toggleOverview(false);
  input.setEnabled(false);
  ui.open({
    heading: 'Армія',
    content: buildArmyView(state, (troopId) => {
      dismiss(state.army, troopId);
      fillBattle(state.army);
      autosaveSoon();
      ui.replaceClose();
      openArmy();
    }, (troopId) => {
      if (!toggleBattle(state.army, troopId)) ui.toast('У бою вже повний склад');
      autosaveSoon();
      ui.replaceClose();
      openArmy();
    }, (troopId) => openTroopInfo(troopId, openArmy)),
    closeLabel: 'Повернутися',
  }, () => input.setEnabled(!isTimeOver(state.clock)));
}
document.getElementById('army-btn').addEventListener('click', openArmy);

function update(dt) {
  const { hero } = state;
  if (updateHero(hero, dt)) {
    revealAroundHero();
    updateHud();
    autosaveSoon();
    const city = cityAt(state.map, hero.x, hero.y);
    const dwelling = dwellingAt(state.map, hero.x, hero.y);
    const chest = chestAt(state.map, hero.x, hero.y);
    const scroll = scrollAt(state.map, hero.x, hero.y);
    const wizard = wizardAt(state.map, hero.x, hero.y);
    const tp = teleportAt(state.map, hero.x, hero.y);
    const arrive = () => {
      if (isTimeOver(state.clock)) gameOverByTime();
      else if (wizard) meetWizard(wizard);
      else if (chest) takeChest(chest);
      else if (scroll) takeScroll(scroll);
      else if (city) enterCity(city);
      else if (dwelling) enterDwelling(dwelling);
      else if (tp) useTeleport(tp);
    };
    showWeekReports(arrive);
  }
  if (!isMoving(hero) && !ui.isOpen() && !overviewOpen && !battleView.isActive() && !isTimeOver(state.clock)) {
    const dir = input.takeDirection(CONFIG.comboDelay * 1000);
    if (wizardMet) { const w = wizardMet; wizardMet = null; meetWizard(w); return; }
    if (ambush) { enemyAmbush(ambush); return; }
    const castle = dir && castleAt(state.map, hero.x + dir.dx, hero.y + dir.dy);
    const foe = dir && enemyAt(state.map, hero.x + dir.dx, hero.y + dir.dy);
    if (castle) meetCastle(castle);
    else if (foe) meetEnemy(foe);
    else if (dir) {
      const r = tryMove(hero, state.map, dir.dx, dir.dy, localShip(state));
      if (r.boarded) ui.toast('Ви на кораблі — пливіть водою');
      if (r.landed) ui.toast('Висадка на берег. Корабель чекає тут');
      if (r.moved) spendTime(r.hours);
      else if (r.blocked) ui.toast(`Тут не пройти: ${r.blocked.name.toLowerCase()}`);
    }
  }
  updateCamera(state.camera, heroDrawPos(hero));
}

// --- Вороги й бій ---
const MOCKS = [
  'Вороги регочуть: «Герой без війська? Іди найми хоч селян!»',
  'Вороги свистять услід: «Самотній лицар — легка здобич для ворон!»',
  'Вороги глузують: «Повертайся, коли матимеш армію!»',
];
const squadList = (list) => list.map((u) => `${TROOP_BY_ID[u.troop].name} × ${formatMoney(u.count)}`).join(', ');

let lastMock = -1e9;
// Оцінка шансів (пробні бої комп'ютер проти комп'ютера), рядок для вікна.
function oddsLine(enemy, mine, enemyAttacks) {
  const squads = mine.map((u) => ({ troop: u.troop, count: u.count, cap: authorityCap(state.hero, u.troop) }));
  const p = estimateOdds(squads, enemy.army.map((u) => ({ ...u })), enemyAttacks);
  return `Шанси на перемогу: ${oddsWord(p)} (≈${Math.round(p * 20) * 5}%)`;
}

// Переслідувач дістав героя: без армії лише глузує, з армією — нападає.
let ambush = null;
function enemyAmbush(enemy) {
  ambush = null;
  if (!state.map.enemies.includes(enemy)) return;
  const mine = state.army.filter((u) => u.inBattle && u.count > 0);
  if (!mine.length) { ui.toast(MOCKS[Math.floor(Math.random() * MOCKS.length)]); return; }
  input.setEnabled(false);
  ui.open({
    heading: 'Напад!',
    text: `Вас наздогнали: ${describeArmy(enemy.army)}.\n${oddsLine(enemy, mine, true)}\nБою не уникнути.`,
    closeLabel: 'До бою',
  }, () => startBattle(enemy, mine, true));
}

function meetEnemy(enemy) {
  const mine = state.army.filter((u) => u.inBattle && u.count > 0);
  if (!mine.length) { // без армії вороги лише глузують (правило KB2)
    if (performance.now() - lastMock < 1500) return;
    lastMock = performance.now();
    ui.toast(MOCKS[Math.floor(Math.random() * MOCKS.length)]);
    return;
  }
  input.setEnabled(false);
  ui.open({
    heading: 'Ворожий загін',
    text: `Попереду: ${describeArmy(enemy.army)}.\nВаші сили в бою: ${squadList(mine)}.\n${oddsLine(enemy, mine, false)}`,
    closeLabel: 'Відійти',
    buttons: [{ label: 'Атакувати', onClick() { ui.replaceClose(); startBattle(enemy, mine, false); } }],
  }, () => { // відмова битися
    if (refuseBattle(state.hero, enemy)) ui.toast('Ворог розлютився й тепер переслідує вас!');
    autosaveSoon();
    resumeInput();
  });
}

// enemyAttacks — ворог сам напав (переслідувач): тоді він нападник (сторона A), і час не витрачається.
// castle — штурм замку лиходія (enemy — сам замок із гарнізоном).
function startBattle(enemy, mine, enemyAttacks, castle = null) {
  input.setEnabled(false);
  if (overviewOpen) toggleOverview(false);
  if (!enemyAttacks) spendTime(OPTIONS.stepHours); // бій — дія, забирає годину
  const start = mine.map((u) => ({ troop: u.troop, count: u.count, cap: authorityCap(state.hero, u.troop) }));
  const enemyStart = enemy.army.map((u) => ({ ...u }));
  const side = enemyAttacks ? 'B' : 'A';
  const b = enemyAttacks ? createBattle(enemyStart, start, 'B') : createBattle(start, enemyStart, 'A');
  state.hero.refusals = 0; // бій перериває серію відмов
  state.battle = b; // для налагодження з консолі (не зберігається)
  battleView.start(b, (result) => {
    state.battle = null;
    const rep = applyOutcome(state, enemy, result, {
      mine: start, left: survivors(b, side), enemyStart, enemyLeft: survivors(b, side === 'A' ? 'B' : 'A'),
    });
    fillBattle(state.army);
    const next = castle ? siegeResult(castle, result, rep) : afterAction;
    if (result !== 'win') teleportHero();
    // Замість переможеного десь з'являється новий — за силою героя й переможеного.
    if (!castle) refillEnemies(state.map, state.hero, state.army, result === 'win' ? armyLoadOf(enemyStart) : null);
    afterStateChange();
    autosaveNow();
    showBattleReport(rep, next);
  }, !!continentOf(state.map).dark);
}

// Наслідки штурму: перемога — нагорода й частина карти; невдача — облогова зброя пропадає.
// Повертає, що показати після звіту про бій (зібрану стару карту, фінал або нічого особливого).
function siegeResult(castle, result, rep) {
  const v = VILLAIN_BY_ID[castle.villain];
  if (castle.occupied) { // замок, який зайняли розбійники
    if (result === 'win') {
      castle.occupied = false;
      castle.army = [];
      castle.occupyAt = null; // відлік почнеться заново
      rep.extra = ['Замок знову ваш! Лиште в ньому гарнізон, інакше розбійники повернуться.'];
    } else {
      state.siege = false;
      castle.army = occupantArmy(state.map, castle.lastLoad);
      rep.extra = ['Облогову зброю втрачено.', 'Розбійники поповнили загони.'];
    }
    return afterAction;
  }
  if (result === 'win') {
    castle.captured = true;
    castle.army = [];
    const reward = villainReward(v);
    state.economy.gold += reward;
    if (v.final) {
      recordVictory(state);
      rep.extra = [`${v.name} переможений! Скарбниця Темного замку: +${formatMoney(reward)} грошинок.`];
      return showVictory;
    }
    state.hero.pieces.push(v.id);
    state.contract = null;
    rep.extra = [`${v.name} у полоні! Нагорода за контракт: +${formatMoney(reward)} грошинок.`,
      `Ви отримали частину старої карти (${state.hero.pieces.length} з ${MAP_PIECES}).`];
    if (unlockDark(state)) return showOldMap;
  } else {
    state.siege = false;
    castle.army = garrisonOf(state.map, castle.villain); // гарнізон поповнюється до повної сили
    rep.extra = ['Облогову зброю втрачено.', 'Лиходій поповнив гарнізон до повної сили.'];
  }
  return afterAction;
}

// Останню частину старої карти знайдено — відкрито Темний континент.
function showOldMap() {
  input.setEnabled(false);
  ui.open({
    heading: 'Стару карту складено!',
    text: `Усі ${MAP_PIECES} частин зійшлися, і на пергаменті проступили обриси невідомої землі — це Темний континент.\n\n`
      + `Там стоїть Темний замок, а в ньому — ${VILLAIN_BY_ID[MAP_PIECES].name}, якому служили всі ваші лиходії.\n\n`
      + 'Відпливайте туди кораблем із будь-якого порту. Візьміть облогову зброю й найкраще військо.',
    closeLabel: 'Далі',
  }, afterAction);
}

// Фінал: підсумок перемоги. Далі можна грати вільно або почати нову гру.
function showVictory() {
  input.setEnabled(false);
  ui.open({
    heading: 'Темний замок узято!',
    text: 'Над Темним континентом уперше за сто років сходить сонце. Землі вільні, а ваше ім\'я співатимуть кобзарі.',
    content: buildVictoryView(state),
    buttons: [{ label: 'Нова гра', onClick: confirmNewGame }],
    closeLabel: 'Грати далі',
  }, afterAction);
}

// Після поразки чи відступу герой опиняється у випадковому вільному місці.
// anyContinent — можливо, й на іншому континенті (злий чарівник). Корабель лишається, де був.
function teleportHero(anyContinent = false) {
  // На Темний континент чари не закидають, а звідти не виносять.
  const open = CONTINENTS.map((_, i) => i).filter((i) => i !== DARK_INDEX);
  const index = anyContinent && state.world.current !== DARK_INDEX ? open[Math.floor(Math.random() * open.length)] : state.world.current;
  const map = state.world.continents[index];
  const spots = freeTiles(map, index === state.world.current ? state.hero : null);
  if (!spots.length) return;
  enterContinent(state, index, spots[Math.floor(Math.random() * spots.length)]);
  ambush = null;
}

// Переміщення на інший континент (корабель чи чари): нове вікно огляду, туман, підпис.
function afterContinentChange() {
  ambush = null;
  wizardMet = null;
  afterStateChange();
  autosaveNow();
}

function showBattleReport(r, next = afterAction) {
  const head = { win: 'Перемога!', lose: 'Поразка', retreat: 'Відступ' }[r.result];
  const lines = [
    `Авторитет: ${r.delta > 0 ? '+' : '−'}${formatMoney(Math.abs(r.delta))} (${formatMoney(r.authorityBefore)} → ${formatMoney(r.authorityAfter)})`,
  ];
  if (r.gold) lines.push(`Трофеї: +${formatMoney(r.gold)} грошинок`);
  lines.push(r.lost.length ? `Утрати: ${squadList(r.lost)}` : 'Утрат немає');
  if (r.gained?.length) lines.push(`Поповнення: ${squadList(r.gained)}`);
  if (r.extra) lines.push('', ...r.extra);
  if (r.result !== 'win') lines.push('', 'Розбитий герой опинився в незнайомому місці.');
  input.setEnabled(false);
  ui.open({ heading: head, text: lines.join('\n'), closeLabel: 'Далі' }, next);
}

// --- Чарівники ---
// Збереження гри (у слот чи файл): чарівники на всіх континентах зникають — у збереженні їх немає (від Миколи).
function vanishWizards() {
  for (const m of state.world.continents) m.wizards.length = 0;
  wizardMet = null;
}

let wizardMet = null; // злий чарівник дістав героя — покажемо, щойно герой зупиниться
function meetWizard(w) {
  removeWizard(state.map, w);
  input.setEnabled(false);
  if (w.kind === 'bad') {
    const from = state.world.current;
    let text = badCurse(state, () => { teleportHero(true); });
    if (state.world.current !== from) text += `\nВи на іншому континенті: «${state.map.name}».`;
    afterStateChange();
    autosaveSoon();
    ui.open({ heading: 'Злий чарівник', text, closeLabel: 'Далі' }, afterAction);
    return;
  }
  ui.open({
    heading: 'Добрий чарівник',
    text: `«Обери один дар, мандрівнику». Сила дарів залежить від вашої магічної сили (${state.hero.magic}).`,
    buttons: goodGifts(state).map((g) => ({
      label: g.label, note: g.note, disabled: g.disabled,
      onClick() {
        if (g.id === 'workers') { ui.replaceClose(); chooseWorkersToDouble(); return; }
        const msg = applyGift(state, g.id);
        ui.replaceClose();
        updateClock();
        autosaveSoon();
        ui.open({ heading: 'Добрий чарівник', text: msg, closeLabel: 'Далі' }, afterAction);
      },
    })),
    closeLabel: 'Нічого не треба',
  }, afterAction);
}

function chooseWorkersToDouble() {
  const done = (msg) => {
    ui.replaceClose(); updateClock(); autosaveSoon();
    ui.open({ heading: 'Добрий чарівник', text: msg, closeLabel: 'Далі' }, afterAction);
  };
  ui.open({
    heading: 'Добрий чарівник',
    text: `Яких робітників подвоїти? Ціна — ${formatMoney(OPTIONS.wizardWorkersPrice)} грошинок.`,
    buttons: WORKERS.map((w) => ({
      label: `${w.name}: ${state.workers[w.id]} → ${state.workers[w.id] * 2}`,
      disabled: !state.workers[w.id],
      onClick() { const n = doubleWorkers(state, w.id); done(`${w.name}: +${n}. Тепер їх ${state.workers[w.id]}.`); },
    })),
    closeLabel: 'Нічого не треба',
  }, afterAction);
}

// --- Кінець тижня (E або кнопка «Тиждень») ---
// Герой чекає до кінця поточного тижня: минає решта годин, далі звичайний тижневий звіт.
function canAct() {
  return state.map && !ui.isOpen() && !overviewOpen && !battleView.isActive()
    && !isMoving(state.hero) && !isTimeOver(state.clock);
}
function endWeek() {
  if (!canAct()) return;
  input.setEnabled(false);
  spendTime(hoursToNextWeek(state.clock));
  autosaveSoon();
  showWeekReports(() => {
    if (isTimeOver(state.clock)) gameOverByTime();
    else input.setEnabled(true);
  });
}
document.getElementById('week-btn').addEventListener('click', () => {
  if (!canAct()) return;
  input.setEnabled(false);
  ui.open({
    heading: 'Закінчити тиждень?',
    text: `Герой відпочиватиме ${hoursToNextWeek(state.clock)} год до кінця тижня.`,
    closeLabel: 'Скасувати',
    buttons: [{ label: 'Так, чекати', onClick() { ui.replaceClose(); input.setEnabled(true); endWeek(); } }],
  }, resumeInput);
});

// --- Час ---
function spendTime(hours) {
  const before = weeksLeft(state.clock);
  spendHours(state.clock, hours);
  // Кожен завершений тиждень — зарплата, утримання й звіт (покажемо, коли крок завершиться).
  for (let w = before; w > weeksLeft(state.clock); w--) {
    pendingReports.push({
      ...settleWeekAndFill(),
      refill: weeklyRefill(state.map),
      workers: weeklyWorkers(state.map),
      weeksLeft: w - 1,
    });
  }
  tickChests(state.map, state.hero, state.clock.hoursLeft);
  tickCastles(state.world, state.clock.hoursLeft); // без повідомлення: гравець дізнається, коли підійде до замку
  tickScrolls(state.map, state.hero, state.clock.hoursLeft);
  tickMarkets(state.map, state.clock.hoursLeft);
  const chase = moveChasers(state.map, state.hero);
  ambush = chase.attacker ?? ambush;
  const wz = tickWizards(state.map, state.hero, state.clock.hoursLeft);
  if (wz.met) wizardMet = wz.met;
  const seen = (w) => Math.max(Math.abs(w.x - state.hero.x), Math.abs(w.y - state.hero.y)) <= (CONFIG.viewTiles - 1) / 2 + 1;
  if (wz.appeared && seen(wz.appeared)) ui.toast(wz.appeared.kind === 'good' ? 'Неподалік з\'явився добрий чарівник — наздоженіть його!' : 'Неподалік з\'явився злий чарівник! Тікайте з рівнини');
  else if (wz.gone.some(seen)) ui.toast('Чарівник зник');
  if (chase.gaveUp.length) ui.toast('Переслідувач відстав і відмовився від погоні');
  updateClock();
}

function settleWeekAndFill() {
  const r = settleWeek(state.economy, state.army);
  fillBattle(state.army); // місця тих, хто пішов, займає запас
  return r;
}

// --- Тижневий звіт ---
const pendingReports = [];
function showWeekReports(then) {
  const r = pendingReports.shift();
  if (!r) { then(); return; }
  input.setEnabled(false);
  const lines = [
    `Зарплата: +${formatMoney(r.income)}`,
    r.lines.length ? `Утримання військ: −${formatMoney(r.paid)}` : 'Утримання військ: 0 (армії немає)',
    ...r.lines.map((l) => l.paid
      ? `  • ${l.name}: ${l.count} × ${l.price} × ${OPTIONS.upkeepPercent}% = ${formatMoney(l.total)}`
      : `  • ${l.name}: не вистачило ${formatMoney(l.total)} — загін пішов з армії`),
    `Разом за тиждень: ${r.income - r.paid >= 0 ? '+' : '−'}${formatMoney(Math.abs(r.income - r.paid))}`,
    `Гроші: ${formatMoney(r.before)} → ${formatMoney(r.after)}`,
    '',
    `Цей тиждень — тиждень: ${r.refill.name}.`,
    r.refill.refilled
      ? `Пірамідки з цим військом поповнено до максимуму (${r.refill.refilled}).`
      : 'Знайдених пірамідок з цим військом поки немає.',
  ];
  if (r.workers) {
    lines.push('', `До міста ${r.workers.city} прибули робітники: `
      + Object.entries(r.workers.added).map(([id, n]) => `${WORKER_BY_ID[id].name.toLowerCase()} +${n}`).join(', ') + '.');
  }
  ui.open(
    { heading: `Тиждень минув (лишилось ${r.weeksLeft})`, text: lines.join('\n'), closeLabel: 'Далі' },
    () => { input.setEnabled(true); showWeekReports(then); },
  );
}

function updateClock() {
  const c = state.clock;
  clockEl.innerHTML = '';
  const big = document.createElement('div');
  big.className = 'clock-weeks';
  big.textContent = `Тижнів: ${weeksLeft(c)}`;
  const small = document.createElement('div');
  small.className = 'clock-hours';
  small.textContent = `до кінця тижня: ${hoursToNextWeek(c)} год`;
  const gold = document.createElement('div');
  gold.className = 'clock-gold';
  gold.textContent = `Гроші: ${formatMoney(state.economy.gold)}`;
  const auth = document.createElement('div');
  auth.className = 'clock-gold';
  auth.textContent = `Авторитет: ${formatMoney(state.hero.authority)}`;
  const magic = document.createElement('div');
  magic.className = 'clock-gold';
  magic.textContent = `Магія: ${state.hero.magic}`;
  clockEl.append(big, small, gold, auth, magic);
}

function gameOverByTime() {
  input.setEnabled(false);
  ui.open({ heading: 'Час вийшов', text: 'Тижні скінчилися. Гру завершено.' }, () => input.setEnabled(false));
}

// Відкриває туман у межах вікна огляду навколо героя.
// Тут же визначаємо тип війська в щойно знайдених пірамідках.
function revealAroundHero() {
  reveal(state.map, state.hero.x, state.hero.y, (CONFIG.viewTiles - 1) / 2);
  for (const d of discoverDwellings(state.map)) ui.toast(`Знайдено пірамідку: ${troopName(d)}`);
}

function updateHud() {
  const { hero } = state;
  const t = terrainAt(state.map, hero.x, hero.y);
  const city = cityAt(state.map, hero.x, hero.y);
  const d = dwellingAt(state.map, hero.x, hero.y);
  const place = city ? city.name : d ? `Пірамідка (${troopName(d)})`
    : teleportAt(state.map, hero.x, hero.y) ? 'Пірамідка-телепорт' : t?.name ?? '';
  hud.textContent = `${state.map.name} · (${hero.x}, ${hero.y}) · ${hero.onShip ? 'на кораблі' : place}`;
}

// --- Нова гра, збереження, завантаження ---
function newGame() {
  state.clock = createClock(OPTIONS.totalWeeks);
  state.world = createWorld(state.clock.hoursLeft, TEST_MODE);
  const map = state.map = state.world.continents[0];
  state.hero = createHero(map.start.x, map.start.y);
  state.hero.maps = [0];
  state.hero.pieces = [];
  state.contract = null;
  state.siege = false;
  state.victory = null;
  state.economy = createEconomy();
  state.army = [];
  state.workers = emptyWorkers();
  state.ship = null;
  state.cargo = emptyCargo();
  state.spells = emptySpells();
  pendingReports.length = 0;
  ambush = null;
  wizardMet = null;
  afterStateChange();
}

function loadData(data) {
  const parts = deserialize(data); // кидає помилку, якщо дані зіпсовані
  const { world } = parts;
  completeWorld(world, parts.clock.hoursLeft); // збереження до континентів — догенеровуємо решту
  // Нова місцевість континентів: ті, чиєї карти в героя немає (і де немає корабля), генеруємо заново.
  if (parts.regenUnseen) world.continents.forEach((m, i) => {
    if (i !== world.current && !parts.hero.maps.includes(i) && parts.ship?.continent !== i) world.continents[i] = createContinent(i, parts.clock.hoursLeft);
  });
  for (const m of world.continents) {
    // Старі збереження тестової карти (до пірамідок) — додаємо пірамідки з її поточної версії.
    if (m.dwellings.length === 0 && m.name === TEST_MAP.name) m.dwellings = createMapFromRows(TEST_MAP).dwellings;
    const at = m === world.continents[world.current] ? parts.hero : m.start;
    // Збереження до появи скринь — розставляємо стартові.
    if (m.nextChestAt === null) initChests(m, at, parts.clock.hoursLeft);
    initScrolls(m, parts.clock.hoursLeft); // сувої не зберігаються
    updateCoasts(m); // причали й біля діагональної води та прокопаних каналів
    if (m.castles === null) placeCastles(m); // збереження до замків
    else fixCastleFootprint(m); // замок тепер на 3 клітинки
    if (parts.regarrison) for (const c of m.castles) if (!c.captured) c.army = garrisonOf(m, c.villain); // сильніші гарнізони
    if (m.teleports === null) placeTeleports(m); // збереження до телепортів
    // Збереження до появи ворогів — розставляємо їх.
    if (m.enemies === null) placeEnemies(m, at, parts.army);
    else refillEnemies(m, at, parts.army);
  }
  state.world = world;
  state.map = world.continents[world.current];
  state.hero = createHero(parts.hero.x, parts.hero.y, parts.hero.authority);
  state.hero.refusals = parts.hero.refusals;
  state.hero.magic = parts.hero.magic;
  state.hero.maps = parts.hero.maps;
  state.hero.pieces = parts.hero.pieces;
  state.contract = parts.contract;
  state.siege = parts.siege;
  state.victory = parts.victory;
  state.clock = parts.clock;
  state.economy = parts.economy;
  state.army = parts.army;
  state.workers = parts.workers;
  state.ship = parts.ship;
  state.cargo = parts.cargo;
  state.spells = parts.spells;
  state.hero.onShip = parts.hero.onShip && !!localShip(state);
  pendingReports.length = 0;
  ambush = null;
  wizardMet = null;
  const mapDone = unlockDark(state); // усі частини зібрано ще до появи фіналу
  afterStateChange();
  if (mapDone) showOldMap();
}

function afterStateChange() {
  if (overviewOpen) toggleOverview(false);
  input.setEnabled(!isTimeOver(state.clock));
  revealAroundHero();
  updateHud();
  updateClock();
  renderer.resize(); // розмір панелі вгорі вже відомий — вписуємо карту між нею і хрестиком
}

// Автозбереження: не частіше ніж раз на 2 секунди, а також коли вкладку ховають/закривають.
let autosaveTimer = 0;
function autosaveSoon() {
  if (autosaveTimer) return;
  autosaveTimer = setTimeout(() => { autosaveTimer = 0; saveToSlot(SLOTS.auto, state); }, 2000);
}
function autosaveNow() {
  clearTimeout(autosaveTimer); autosaveTimer = 0;
  if (state.map) saveToSlot(SLOTS.auto, state);
}
window.addEventListener('pagehide', autosaveNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) autosaveNow(); });

const describe = (slot) => describeSave(readSlot(slot), weeksLeft);
const resumeInput = () => input.setEnabled(!isTimeOver(state.clock));

function openMenu() {
  if (ui.isOpen()) return;
  if (overviewOpen) toggleOverview(false);
  input.setEnabled(false);
  const manual = readSlot(SLOTS.manual), auto = readSlot(SLOTS.auto);
  const tryLoad = (data, okText) => {
    ui.replaceClose();
    try { loadData(data); ui.toast(okText); } catch (e) { ui.toast(`Помилка: ${e.message}`); resumeInput(); }
  };
  ui.open({
    heading: 'Меню',
    closeLabel: 'Повернутися до гри',
    buttons: [
      // На інший континент — лише морем: пункт є, тільки коли герой на кораблі (або перенесе добрий чарівник).
      ...(state.hero.onShip && localShip(state) ? [{ label: 'Перейти на інший континент', note: 'на кораблі; лише туди, чия карта у вас є',
        disabled: battleView.isActive() || isMoving(state.hero) || isTimeOver(state.clock)
          || !state.hero.maps.some((i) => i !== state.world.current),
        onClick() { ui.replaceClose(); openJump(); } }] : []),
      ...(state.victory ? [{ label: 'Підсумок перемоги', onClick() { ui.replaceClose(); showVictory(); } }] : []),
      { label: 'Зберегти гру', note: `зараз: ${describe(SLOTS.manual)}`, onClick() {
        ui.replaceClose();
        vanishWizards();
        ui.toast(saveToSlot(SLOTS.manual, state) ? 'Гру збережено' : 'Не вдалося зберегти');
        resumeInput();
      } },
      { label: 'Завантажити збереження', note: describe(SLOTS.manual), disabled: !manual,
        onClick: () => tryLoad(manual, 'Збереження завантажено') },
      { label: 'Завантажити автозбереження', note: describe(SLOTS.auto), disabled: !auto,
        onClick: () => tryLoad(auto, 'Автозбереження завантажено') },
      { label: 'Нова гра', onClick: confirmNewGame },
      { label: 'Зберегти у файл', note: 'щоб перенести на інший пристрій', onClick() {
        ui.replaceClose(); vanishWizards(); exportToFile(state); resumeInput();
      } },
      { label: `Анімація бою: ${ANIM_SPEEDS[getAnimSpeed()]}`, note: 'натисніть, щоб змінити', onClick() {
        setAnimSpeed((getAnimSpeed() + 1) % ANIM_SPEEDS.length);
        ui.replaceClose(); openMenu();
      } },
      { label: 'Завантажити з файлу', onClick() {
        ui.replaceClose(); resumeInput();
        importFromFile()
          .then((data) => { loadData(data); ui.toast('Гру завантажено з файлу'); })
          .catch((e) => ui.toast(`Помилка: ${e.message}`));
      } },
    ],
  }, resumeInput);
}

// Перехід на інший континент з меню — лише коли герой на кораблі: разом із кораблем у лівий верхній кут
// (перша клітинка води звідти). Пішки на інший континент можна потрапити лише з добрим чарівником.
function openJump() {
  ui.open({
    heading: 'Інший континент',
    buttons: continentButtons([...state.hero.maps].sort((a, b) => a - b), (i) => {
      if (!(state.hero.onShip && localShip(state))) { resumeInput(); return; }
      const map = state.world.continents[i];
      const p = topLeftWater(map);
      enterContinent(state, i, p);
      state.ship = { x: p.x, y: p.y, continent: i };
      state.hero.onShip = true;
      afterContinentChange();
      ui.toast(`Континент «${map.name}»`);
      resumeInput();
    }),
    closeLabel: 'Назад',
  }, resumeInput);
}

// Найближча до лівого верхнього кута клітинка води.
function topLeftWater(map) {
  for (let d = 0; d < map.width + map.height; d++) {
    for (let x = 0; x <= d; x++) {
      const y = d - x;
      if (x < map.width && y < map.height && map.tiles[y * map.width + x] === 'water') return { x, y };
    }
  }
  return { ...map.start };
}

function confirmNewGame() {
  ui.replaceClose();
  ui.open({
    heading: 'Почати нову гру?',
    text: 'Поточний прогрес, якщо його не збережено, буде втрачено (автозбереження перезапишеться).',
    closeLabel: 'Скасувати',
    buttons: [{ label: 'Так, нова гра', onClick() { ui.replaceClose(); newGame(); autosaveNow(); ui.toast('Нова гра'); } }],
  }, resumeInput);
}

document.getElementById('menu-btn').addEventListener('click', openMenu);

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  update(dt);
  if (overviewOpen) renderer.renderOverview(state, now / 1000);
  else renderer.render(state, now / 1000);
  requestAnimationFrame(frame);
}

// Старт: продовжуємо з автозбереження, якщо воно є.
const autoData = readSlot(SLOTS.auto);
let resumed = false;
if (autoData) {
  try { loadData(autoData); resumed = true; } catch (e) { console.warn('Автозбереження пошкоджене', e); }
}
if (!resumed) newGame();
else ui.toast('Продовжуємо гру (автозбереження)');
requestAnimationFrame(frame);
