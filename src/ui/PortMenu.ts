// The harbour screen: where the trading game happens.

import type { Game } from '../core/Game';
import type { PortDef, CommodityId } from '../world/WorldData';
import { COMMODITIES, freshnessValue } from '../economy/Market';
import { SPECIES, speciesById } from '../fishing/Species';
import { BOATS } from '../boat/BoatTypes';
import { PATTERNS } from '../env/Weather';
import { fmtMoney, fmtTime } from './Hud';

type Tab = 'fish' | 'goods' | 'chandler' | 'yard' | 'office';

const SONAR_PRICE = 2500;
const NET_PRICE = (lvl: number) => 3500 * lvl * lvl;
const TRADE_IN = 0.6;

export class PortMenu {
  private el: HTMLElement;
  private port: PortDef | null = null;
  private tab: Tab = 'fish';
  private refreshTimer = 0;

  constructor(private g: Game) {
    this.el = document.createElement('div');
    this.el.id = 'port';
    this.el.className = 'hidden';
    document.body.appendChild(this.el);
    this.el.addEventListener('click', (e) => this.onClick(e));
  }

  get isOpen() {
    return !this.el.classList.contains('hidden');
  }

  open(port: PortDef) {
    this.port = port;
    this.tab = 'fish';
    this.el.classList.remove('hidden');
    this.render();
  }

  close() {
    this.el.classList.add('hidden');
    this.port = null;
  }

  tick(dt: number) {
    // Prices move while you stand there (NPCs sell, towns eat): refresh now and then.
    this.refreshTimer -= dt;
    if (this.refreshTimer <= 0) { this.refreshTimer = 2; this.render(); }
  }

  private onClick(e: MouseEvent) {
    const t = (e.target as HTMLElement).closest('[data-act]') as HTMLElement | null;
    if (!t || !this.port) return;
    const act = t.dataset.act!, arg = t.dataset.arg ?? '';
    const g = this.g, p = g.player, port = this.port, eco = g.economy;
    const toast = (m: string, kind: 'info' | 'warn' | 'money' = 'info') => g.hud.toast(m, kind);
    switch (act) {
      case 'tab': this.tab = arg as Tab; break;
      case 'leave': g.undock(); return;
      case 'sell-lot': {
        const i = Number(arg);
        const lot = p.lots[i];
        if (!lot) break;
        const rev = eco.sellFish(port.id, lot.species, lot.kg, lot.freshness, lot.gutted);
        p.money += rev;
        p.stats.earned += rev;
        p.lots.splice(i, 1);
        toast(`Sold ${lot.kg.toFixed(1)} kg ${speciesById(lot.species).name} for ${fmtMoney(rev)}.`, 'money');
        break;
      }
      case 'sell-all-fish': {
        let total = 0;
        for (const lot of p.lots) total += eco.sellFish(port.id, lot.species, lot.kg, lot.freshness, lot.gutted);
        p.lots = [];
        p.money += total;
        p.stats.earned += total;
        if (total > 0) toast(`Sold the lot for ${fmtMoney(total)}.`, 'money');
        break;
      }
      case 'buy': {
        const id = arg as CommodityId;
        const c = COMMODITIES.find((x) => x.id === id)!;
        const n = (e as MouseEvent).shiftKey ? 10 : 1;
        for (let i = 0; i < n; i++) {
          if (p.holdFree() < c.crateKg) { toast('No room in the hold.', 'warn'); break; }
          const price = eco.buyPrice(port.id, id);
          if (p.money < price) { toast('Not enough money.', 'warn'); break; }
          if (eco.buyGoods(port.id, id) === null) { toast('Sold out.', 'warn'); break; }
          p.money -= price;
          p.goods[id] = (p.goods[id] ?? 0) + 1;
        }
        break;
      }
      case 'sell': {
        const id = arg as CommodityId;
        const n = (e as MouseEvent).shiftKey ? 10 : 1;
        for (let i = 0; i < n && (p.goods[id] ?? 0) > 0; i++) {
          const price = eco.sellGoods(port.id, id);
          p.money += price;
          p.stats.earned += price;
          p.goods[id]! -= 1;
        }
        break;
      }
      case 'fuel': {
        const need = p.boat.fuelTank - p.fuel;
        const afford = Math.min(need, p.money / port.fuelPrice);
        if (afford < 0.5) { toast(need < 0.5 ? 'Tank is full.' : 'Can\'t afford fuel.', 'warn'); break; }
        p.fuel += afford;
        p.money -= afford * port.fuelPrice;
        toast(`Bunkered ${afford.toFixed(0)} L of diesel for ${fmtMoney(afford * port.fuelPrice)}.`);
        break;
      }
      case 'ice': {
        const kg = Math.min(Number(arg), p.holdFree(), p.money / port.icePrice);
        if (kg < 1) { toast('No room or money for ice.', 'warn'); break; }
        p.ice += kg;
        p.money -= kg * port.icePrice;
        break;
      }
      case 'repair': {
        const cost = this.repairCost();
        if (p.money < cost) { toast('Not enough money for repairs.', 'warn'); break; }
        p.money -= cost;
        p.damage = 0;
        p.bilge = 0;
        toast('The yard patched her up and pumped her dry. Good as new (ish).');
        break;
      }
      case 'sonar':
        if (p.money >= SONAR_PRICE && !p.sonar) { p.money -= SONAR_PRICE; p.sonar = true; toast('Colour fish-finder fitted. Now you can see what\'s down there.'); }
        break;
      case 'net': {
        const cost = NET_PRICE(p.netLevel);
        if (p.money >= cost && p.netLevel < 4) { p.money -= cost; p.netLevel++; toast(`Net upgraded to grade ${p.netLevel}.`); }
        break;
      }
      case 'boat': {
        const nb = BOATS.find((b) => b.id === arg)!;
        const cost = nb.price - p.boat.price * TRADE_IN;
        if (p.money < cost) { toast('The yard laughs politely.', 'warn'); break; }
        const cargo = p.holdUsed();
        if (cargo > nb.hold) { toast('Unload your hold first: it won\'t fit in the new boat.', 'warn'); break; }
        if (p.gear.length) { toast('Haul all your pots and lines before switching boats.', 'warn'); break; }
        p.money -= cost;
        p.boatId = nb.id;
        p.damage = 0;
        p.fuel = Math.min(p.fuel, nb.fuelTank);
        g.spawnBoat();
        g.mooreAt(port);
        toast(`She's yours: the ${nb.name}!`, 'money');
        return;
      }
      case 'home': p.homePort = port.id; toast(`${port.name} is now your home port.`); break;
      case 'save': g.save(); toast('Game saved.'); break;
      case 'reset': if (confirm('Start a brand-new career? This deletes your save.')) g.resetSave(); return;
    }
    g.recordIntel(port);
    this.render();
  }

  private repairCost() {
    return Math.round(this.g.player.damage * this.g.player.boat.price * 0.0015 + this.g.player.damage * 12);
  }

  private render() {
    const port = this.port;
    if (!port) return;
    const g = this.g, p = g.player;
    const tabs: [Tab, string][] = [['fish', 'Fish market'], ['goods', 'Trade goods'], ['chandler', 'Chandlery']];
    if (port.shipyard) tabs.push(['yard', 'Shipyard']);
    tabs.push(['office', 'Harbour office']);
    const body = { fish: () => this.fishTab(), goods: () => this.goodsTab(), chandler: () => this.chandlerTab(), yard: () => this.yardTab(), office: () => this.officeTab() }[this.tab]();
    this.el.innerHTML = `
      <div class="sheet">
        <header>
          <div><h1>${port.name}</h1><p class="dim">${port.blurb}</p></div>
          <div class="right"><div class="money big">${fmtMoney(p.money)}</div>
          <div class="dim">Hold ${p.holdUsed().toFixed(0)} / ${p.boat.hold} kg · Fuel ${p.fuel.toFixed(0)}/${p.boat.fuelTank} L</div></div>
        </header>
        <nav>${tabs.map(([id, l]) => `<button data-act="tab" data-arg="${id}" class="${id === this.tab ? 'on' : ''}">${l}</button>`).join('')}
          <button class="leave" data-act="leave">Cast off ⛵</button></nav>
        <section>${body}</section>
      </div>`;
  }

  private fishTab() {
    const g = this.g, p = g.player, port = this.port!, eco = g.economy;
    const rows = p.lots.map((l, i) => {
      const sp = speciesById(l.species);
      const val = eco.quoteFishSale(port.id, l.species, l.kg, l.freshness, l.gutted);
      const fr = l.freshness;
      const frTxt = freshnessValue(fr) === 0 ? '<span class="bad">rotten</span>' : `${Math.round(fr * 100)}%`;
      return `<tr><td><span class="sw" style="background:${sp.color}"></span>${sp.name}${l.gutted ? ' <span class="tag good">gutted</span>' : ''}</td><td>${Math.round(l.count)}</td><td>${l.kg.toFixed(1)} kg</td><td>${frTxt}</td>
        <td>${fmtMoney(val)}</td><td><button data-act="sell-lot" data-arg="${i}">Sell</button></td></tr>`;
    }).join('');
    const total = p.lots.reduce((a, l) => a + eco.quoteFishSale(port.id, l.species, l.kg, l.freshness, l.gutted), 0);
    const board = SPECIES.map((sp) => {
      const price = eco.fishPrice(port.id, sp.id);
      const rel = price / sp.price;
      const cls = rel > 1.15 ? 'good' : rel < 0.8 ? 'bad' : '';
      return `<div class="pb ${cls}"><span class="sw" style="background:${sp.color}"></span>${sp.name}<b>${fmtMoney(price * 100)}<small>/100kg</small></b></div>`;
    }).join('');
    return `
      <h3>Your catch</h3>
      ${p.lots.length ? `<table class="grid"><tr><th>Species</th><th>Count</th><th>Weight</th><th>Fresh</th><th>Offer</th><th></th></tr>${rows}</table>
      <div class="row"><button class="primary" data-act="sell-all-fish">Sell everything for ${fmtMoney(total)}</button>
      <span class="dim">Prices slide as you sell: the market only eats so much.</span></div>` : '<p class="dim">The hold is empty. Go catch something!</p>'}
      <h3>Today's quay prices</h3><div class="board">${board}</div>`;
  }

  private goodsTab() {
    const g = this.g, p = g.player, port = this.port!, eco = g.economy;
    const rows = COMMODITIES.map((c) => {
      const buy = eco.buyPrice(port.id, c.id), sell = eco.sellPrice(port.id, c.id);
      const have = p.goods[c.id] ?? 0;
      const tag = port.produces.includes(c.id) ? '<span class="tag good">made here</span>' : port.consumes.includes(c.id) ? '<span class="tag hot">wanted</span>' : '';
      const ev = g.economy.events.find((e) => e.portId === port.id && e.key === c.id);
      return `<tr><td>${c.name} ${tag}${ev ? ` <span class="tag ${ev.mult > 1 ? 'hot' : 'good'}">${ev.mult > 1 ? 'shortage' : 'glut'}</span>` : ''}</td><td>${c.crateKg} kg</td><td>${eco.goodsAvailable(port.id, c.id)}</td>
        <td>${fmtMoney(buy)}</td><td><button data-act="buy" data-arg="${c.id}">Buy</button></td>
        <td>${fmtMoney(sell)}</td><td><button data-act="sell" data-arg="${c.id}" ${have ? '' : 'disabled'}>Sell</button></td><td>${have || ''}</td></tr>`;
    }).join('');
    return `<p class="dim">Prices are per crate. Shift-click to trade 10 at a time. Buy where it's made, sell where it's wanted:
      the harbour office keeps the prices you saw on your last visit to each port.</p>
      <table class="grid"><tr><th>Commodity</th><th>Crate</th><th>Stock</th><th>Buy</th><th></th><th>Sell</th><th></th><th>Aboard</th></tr>${rows}</table>`;
  }

  private chandlerTab() {
    const p = this.g.player, port = this.port!;
    const fuelNeed = p.boat.fuelTank - p.fuel;
    const repair = this.repairCost();
    return `<div class="cards">
      <div class="card"><h4>⛽ Diesel</h4><p>${fmtMoney(port.fuelPrice)}/L here.</p><button data-act="fuel" ${fuelNeed < 0.5 ? 'disabled' : ''}>Fill up (${fmtMoney(fuelNeed * port.fuelPrice)})</button></div>
      <div class="card"><h4>❄ Ice</h4><p>${fmtMoney(port.icePrice * 100)}/100 kg. Keep ~15% of your catch weight in ice and fish stays fresh for days.</p>
        <button data-act="ice" data-arg="25">+25 kg</button> <button data-act="ice" data-arg="100">+100 kg</button> <button data-act="ice" data-arg="500">+500 kg</button></div>
      <div class="card"><h4>🔧 Hull repairs</h4><p>Damage ${p.damage.toFixed(0)}%. ${p.damage > 50 ? 'She\'s leaking!' : ''}</p><button data-act="repair" ${p.damage < 1 ? 'disabled' : ''}>Repair (${fmtMoney(repair)})</button></div>
      <div class="card"><h4>📡 Colour fish-finder</h4><p>Shows which species are under the boat.</p>${p.sonar ? '<p class="good">Fitted ✓</p>' : `<button data-act="sonar">Fit for ${fmtMoney(SONAR_PRICE)}</button>`}</div>
      <div class="card"><h4>🕸 Trawl net grade ${p.netLevel}</h4><p>Bigger mouth, bigger bag.</p>${p.netLevel >= 4 ? '<p class="good">Best there is ✓</p>' : `<button data-act="net">Upgrade for ${fmtMoney(NET_PRICE(p.netLevel))}</button>`}</div>
    </div>`;
  }

  private yardTab() {
    const p = this.g.player;
    return `<div class="cards">${BOATS.map((b) => {
      const owned = b.id === p.boatId;
      const cost = b.price - p.boat.price * TRADE_IN;
      return `<div class="card boat ${owned ? 'owned' : ''}"><h4>${b.name}</h4><p>${b.blurb}</p>
        <ul><li>${b.length} m · ${(b.mass / 1000).toFixed(1)} t</li><li>Hold ${b.hold.toLocaleString()} kg · Tank ${b.fuelTank} L</li>
        <li>Top speed ${(b.topSpeed * 1.944).toFixed(0)} kn · burns ${b.burn} L/h</li><li>Gear: ${b.gear.join(', ')} · ${b.maxPots} pots</li></ul>
        ${owned ? '<p class="good">Your boat</p>' : b.price === 0 ? '' : `<button data-act="boat" data-arg="${b.id}">${cost > 0 ? `Buy for ${fmtMoney(cost)}` : `Swap & get ${fmtMoney(-cost)}`} <small>(after trade-in)</small></button>`}</div>`;
    }).join('')}</div>`;
  }

  private officeTab() {
    const g = this.g, p = g.player, port = this.port!;
    const w = g.weather;
    const next = PATTERNS[w.forecast];
    const news = g.economy.events.map((e) => `<li>${e.text} <span class="dim">(${e.hoursLeft.toFixed(0)} h left)</span></li>`).join('') || '<li class="dim">Nothing much happening.</li>';
    const intelRows = g.world.ports.map((pt) => {
      const intel = p.intel[pt.id];
      if (!intel) return `<tr><td>${pt.name}</td><td colspan="4" class="dim">never visited</td></tr>`;
      const age = g.gameHours - intel.hour;
      const best = Object.entries(intel.fish).sort((a, b) => b[1] / speciesById(b[0]).price - a[1] / speciesById(a[0]).price).slice(0, 3)
        .map(([id, pr]) => `${speciesById(id).name} ${fmtMoney(pr * 100)}`).join(', ');
      const wants = pt.consumes.map((c) => COMMODITIES.find((x) => x.id === c)!.name).join(', ');
      const makes = pt.produces.map((c) => COMMODITIES.find((x) => x.id === c)!.name).join(', ') || '—';
      const dist = Math.hypot(pt.dockX - port.dockX, pt.dockZ - port.dockZ) / 1000;
      return `<tr><td>${pt.name}</td><td>${dist.toFixed(1)} km</td><td>${best}<br><span class="dim">per 100 kg</span></td><td>Makes: ${makes}<br>Wants: ${wants}</td><td class="dim">${age < 1 ? 'now' : `${age.toFixed(0)} h ago`}</td></tr>`;
    }).join('');
    return `<div class="cards">
      <div class="card"><h4>🌦 Forecast</h4><p>Now: <b>${PATTERNS[w.current].label}</b>, Force ${w.beaufort()}.</p>
        <p>In about ${Math.max(1, Math.round(w.hoursLeft))} h: <b>${next.label}</b> (${next.wind[0]}–${next.wind[1]} m/s).</p>
        ${next.storm > 0.5 ? '<p class="bad">Small craft warning. Dories stay home.</p>' : ''}</div>
      <div class="card"><h4>📰 Harbour gossip</h4><ul>${news}</ul></div>
      <div class="card"><h4>📒 Your logbook</h4><ul><li>Earned ${fmtMoney(p.stats.earned)}</li><li>Landed ${p.stats.caughtKg.toFixed(0)} kg</li>
        <li>Best fish: ${p.stats.biggest.kg ? `${p.stats.biggest.species} ${p.stats.biggest.kg.toFixed(1)} kg` : '—'}</li><li>Day ${g.day}, ${fmtTime(g.hourOfDay)}</li></ul>
        <button data-act="home">Make this home port</button> <button data-act="save">Save</button> <button data-act="reset" class="danger">New career</button></div>
    </div>
    <h3>Price intel (from your visits)</h3>
    <table class="grid small"><tr><th>Port</th><th>Distance</th><th>Best fish prices</th><th>Trade</th><th>Seen</th></tr>${intelRows}</table>`;
  }
}
