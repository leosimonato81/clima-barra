// Clima na Barra - extensão GNOME Shell
// Dados: Open-Meteo (clima), ipwho.is/geojs.io (localização) - sem chave de API.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import PangoCairo from 'gi://PangoCairo';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {getLoginManager} from 'resource:///org/gnome/shell/misc/loginManager.js';

// ======== CONFIGURAÇÃO ========
const REFRESH_MINUTES = 15;
const FRESH_MINUTES = 5;        // abrir o menu não busca de novo dados mais novos que isto
const STALE_MINUTES = 30;       // a partir daqui, sem conseguir atualizar, a barra esmaece
const LOCATE_MIN_MINUTES = 2;   // intervalo mínimo entre detecções de localização
const POINTS = 6;               // colunas do gráfico
const STEP_HOURS = 4;           // horas entre colunas
const DAYS = 3;                 // próximos dias
const RAIN_LIKELY = 50;         // % a partir da qual a chuva é "provável"
const RAIN_AMOUNT = 0.2;        // mm por hora a partir dos quais há chuva de fato na previsão
const RAIN_HINT_HOURS = 6;      // antecedência do aviso de chuva na barra
// Posição na barra: 'center' (ao lado do relógio), 'right' ou 'left'.
// No centro, índice 0 = à esquerda do relógio; 1 = à direita.
const PANEL_BOX = 'center';
const PANEL_INDEX = 0;
// ==============================

const HOUR = 3600;
const DIM = 170;                // opacidade de textos secundários
const WEEKDAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');
Gio._promisify(Gio.DBusConnection.prototype, 'call', 'call_finish');

const GEO_SOURCES = [
    {
        name: 'ipwho.is',
        url: 'https://ipwho.is/',
        parse: d => d.success && d.latitude != null ? {
            latitude: d.latitude,
            longitude: d.longitude,
            city: [d.city, d.region_code || d.region].filter(Boolean).join(', ') || d.country,
            timezone: d.timezone?.id || 'auto',
        } : null,
    },
    {
        name: 'geojs.io',
        url: 'https://get.geojs.io/v1/ip/geo.json',
        parse: d => d.latitude != null ? {
            latitude: Number(d.latitude),
            longitude: Number(d.longitude),
            city: [d.city, d.region].filter(Boolean).join(', ') || d.country,
            timezone: d.timezone || 'auto',
        } : null,
    },
];

// ---------- Localização salva ----------
// config.json: {mode: 'auto' | 'fixed', city, latitude, longitude, timezone, networks}
// 'networks' guarda a cidade que a pessoa corrigiu em cada rede (id da conexão -> cidade).

const autoLocation = () => ({
    mode: 'auto', city: 'Localizando…', latitude: null, longitude: null, timezone: 'auto',
});

const hasCoords = p => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude);

function loadConfig(path) {
    let cfg = {};
    try {
        const [, bytes] = GLib.file_get_contents(path);
        cfg = JSON.parse(new TextDecoder().decode(bytes)) ?? {};
    } catch (e) {
        console.log(`[clima-barra] usando localização automática (${e.message})`);
    }
    const loc = cfg.mode !== 'auto' && hasCoords(cfg) ? {
        mode: 'fixed',
        city: cfg.city || `${cfg.latitude}, ${cfg.longitude}`,
        latitude: cfg.latitude,
        longitude: cfg.longitude,
        timezone: cfg.timezone || 'auto',
    } : autoLocation();
    return {loc, networks: cfg.networks ?? {}};
}

function saveConfig(path, loc, networks) {
    try {
        GLib.file_set_contents(path,
            JSON.stringify({...loc.mode === 'auto' ? {mode: 'auto'} : loc, networks}, null, 2));
    } catch (e) {
        console.warn(`[clima-barra] não foi possível salvar config.json: ${e.message}`);
    }
}

// Identificador local da rede em uso, ou null. Nunca sai do computador.
async function currentNetwork(cancellable) {
    const get = async (path, iface, prop) => {
        const reply = await Gio.DBus.system.call('org.freedesktop.NetworkManager', path,
            'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', [iface, prop]),
            null, Gio.DBusCallFlags.NONE, 3000, cancellable);
        return reply.recursiveUnpack()[0];
    };
    try {
        const nm = 'org.freedesktop.NetworkManager';
        const active = await get('/org/freedesktop/NetworkManager', nm, 'PrimaryConnection');
        return active === '/' ? null : await get(active, `${nm}.Connection.Active`, 'Uuid');
    } catch (e) {
        if (cancellable?.is_cancelled())
            throw e;
        return null;
    }
}

// ---------- Interpretação da previsão ----------

function weatherInfo(code, isDay = true) {
    const night = isDay ? '' : '-night';
    if (code === 0) return [`weather-clear${night}-symbolic`, 'Céu limpo'];
    if (code === 1) return [`weather-clear${night}-symbolic`, isDay ? 'Predomínio de sol' : 'Céu quase limpo'];
    if (code === 2) return [`weather-few-clouds${night}-symbolic`, 'Parcialmente nublado'];
    if (code === 3) return ['weather-overcast-symbolic', 'Nublado'];
    if (code === 45 || code === 48) return ['weather-fog-symbolic', 'Neblina'];
    if (code >= 51 && code <= 57) return ['weather-showers-scattered-symbolic', 'Garoa'];
    if (code === 61 || code === 80) return ['weather-showers-scattered-symbolic', 'Chuva fraca'];
    if ((code >= 63 && code <= 67) || code === 81 || code === 82) return ['weather-showers-symbolic', 'Chuva'];
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ['weather-snow-symbolic', 'Neve'];
    if (code >= 95) return ['weather-storm-symbolic', 'Tempestade'];
    return ['weather-severe-alert-symbolic', 'Desconhecido'];
}

const isWet = code => (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95;

function hourName(h) {
    if (h === 0) return 'meia-noite';
    return h === 12 ? 'meio-dia' : `${h}h`;
}

function sinceHour(h) {
    if (h <= 1) return `da ${hourName(h)}`;
    return h === 12 ? 'do meio-dia' : `das ${h}h`;
}

function untilHour(h) {
    if (h <= 1) return `até a ${hourName(h)}`;
    return h === 12 ? 'até o meio-dia' : `até as ${h}h`;
}

// Converte a resposta da API no que a interface mostra.
function parseForecast(json, now) {
    const {current: cur, hourly: hr, daily, utc_offset_seconds: offset} = json;
    // Horário na cidade exibida, que pode não estar no fuso do computador.
    const cityTime = t => GLib.DateTime.new_from_unix_utc(t + offset);
    const hourOf = t => cityTime(t).get_hour();

    const start = Math.max(0, hr.time.findLastIndex(t => t <= now));
    // A chance em hr.time[i] se refere à hora que TERMINA em hr.time[i].
    const next24 = [];
    for (let i = start + 1; i <= start + 24 && i < hr.time.length; i++)
        next24.push({
            from: hr.time[i] - HOUR,
            rain: hr.precipitation_probability[i] ?? 0,
            amount: hr.precipitation[i] ?? 0,
        });

    const points = [];
    for (let n = 0; n < POINTS; n++) {
        const i = start + n * STEP_HOURS;
        // Pior tempo e maior chance de chuva até a próxima coluna, para não esconder picos.
        let worst = i;
        for (let j = i; j < i + STEP_HOURS; j++) {
            if (hr.weather_code[j] > hr.weather_code[worst])
                worst = j;
        }
        points.push({
            // O período a que a chance de chuva se refere.
            label: `${hourOf(hr.time[i])}–${hourOf(hr.time[i] + STEP_HOURS * HOUR)}h`,
            temp: n === 0 ? cur.temperature_2m : hr.temperature_2m[i],
            rain: Math.max(0, ...next24.slice(n * STEP_HOURS, (n + 1) * STEP_HOURS).map(h => h.rain)),
            icon: n === 0
                ? weatherInfo(cur.weather_code, cur.is_day === 1)[0]
                : weatherInfo(hr.weather_code[worst], hr.is_day[worst] === 1)[0],
        });
    }

    // É uma previsão, não uma observação: o texto nunca afirma que está chovendo.
    const isTomorrow = t => cityTime(t).get_day_of_month() !== cityTime(now).get_day_of_month();
    const maxRain = Math.max(0, ...next24.map(h => h.rain));
    const wetNow = isWet(cur.weather_code);
    const first = wetNow ? 0 : next24.findIndex(h => h.rain >= RAIN_LIKELY);
    let summary, detail = null, hint = null;
    if (first >= 0) {
        const from = next24[first].from;
        const endIndex = next24.findIndex((h, i) => i > first && h.rain < RAIN_LIKELY);
        const end = next24[endIndex]?.from;
        const endHour = end && hourOf(end);
        if (from <= now) {
            const day = end && isTomorrow(end) && endHour !== 0 ? ' de amanhã' : '';
            summary = end
                ? `Pode chover ${untilHour(endHour)}${day}`
                : 'Pode chover nas próximas 24 horas';
        } else {
            const day = isTomorrow(from) ? 'amanhã, ' : '';
            summary = end
                ? `Pode chover ${day}entre ${hourName(hourOf(from))} e ${hourName(endHour)}`
                : `Pode chover ${day}a partir ${sinceHour(hourOf(from))}`;
        }
        if (!wetNow && from - now <= RAIN_HINT_HOURS * HOUR)
            hint = from <= now ? `${next24[first].rain}%` : `${hourOf(from)}h`;

        // A chance pode ser alta horas antes de a previsão indicar alguma quantidade de chuva.
        const period = next24.slice(first, endIndex < 0 ? undefined : endIndex);
        const wettest = period.findIndex(h => h.amount >= RAIN_AMOUNT);
        if (!wetNow && wettest > 0) {
            const t = period[wettest].from;
            const day = isTomorrow(t) && !isTomorrow(from) ? ' de amanhã' : '';
            detail = `Mais provável a partir ${sinceHour(hourOf(t))}${day}`;
        }
    } else if (maxRain >= 20) {
        summary = `Pouca chance de chuva (até ${maxRain}%)`;
    } else {
        summary = 'Sem chuva nas próximas 24 horas';
    }

    const days = [];
    for (let i = 1; i <= DAYS; i++) {
        days.push({
            label: i === 1 ? 'Amanhã' : WEEKDAYS[cityTime(daily.time[i]).get_day_of_week() - 1],
            icon: weatherInfo(daily.weather_code[i])[0],
            max: Math.round(daily.temperature_2m_max[i]),
            min: Math.round(daily.temperature_2m_min[i]),
        });
    }

    const [icon, name] = weatherInfo(cur.weather_code, cur.is_day === 1);
    return {
        icon, summary, detail, hint, points, days,
        condition: wetNow ? `Possível ${name.toLowerCase()}` : name,
        temp: Math.round(cur.temperature_2m),
        feels: Math.round(cur.apparent_temperature),
        max: Math.round(daily.temperature_2m_max[0]),
        min: Math.round(daily.temperature_2m_min[0]),
    };
}

// ---------- Interface ----------

// 'vertical' foi descontinuado no GNOME 48 e 'orientation' não existe antes dele;
// pelo layout_manager funciona em todas as versões.
function column(props = {}) {
    const box = new St.BoxLayout(props);
    box.layout_manager.orientation = Clutter.Orientation.VERTICAL;
    return box;
}

function evenRow(props = {}) {
    const row = new St.BoxLayout({x_expand: true, ...props});
    row.layout_manager.homogeneous = true;
    return row;
}

const centered = (Type, props) => new Type({x_align: Clutter.ActorAlign.CENTER, ...props});

const ClimaIndicator = GObject.registerClass(
class ClimaIndicator extends PanelMenu.Button {
    _init(configPath, saved = null) {
        super._init(0.5, 'Clima na Barra');
        this._configPath = configPath;
        const {loc, networks} = loadConfig(configPath);
        this._loc = loc;
        this._networks = networks;  // cidades corrigidas, por rede
        this._network = null;       // rede em que a localização atual foi obtida
        this._session = new Soup.Session({timeout: 20});
        this._forecast = null;
        this._updatedAt = 0;        // hora (unix) da última atualização com sucesso
        this._locatedAt = null;     // relógio monotônico da última detecção com sucesso
        this._failures = 0;
        this._cancellable = null;   // presente enquanto há uma atualização em andamento
        this._searchCancellable = null;
        this._timer = 0;
        this._locResults = [];

        this._buildPanel();
        this._buildPopup();
        this._syncLocation();

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open && this._age() >= FRESH_MINUTES * 60 && !this._cancellable)
                this._refresh();
        });

        // Atualiza ao recuperar a rede e ao voltar da suspensão.
        this._monitor = Gio.NetworkMonitor.get_default();
        this._monitor.connectObject('network-changed', (_n, available) => {
            // No modo automático, outra rede pode significar outra cidade.
            if (available && (this._loc.mode === 'auto' || this._failures > 0 || this._age() >= REFRESH_MINUTES * 60))
                this._schedule(3);
        }, this);
        getLoginManager().connectObject('prepare-for-sleep', (_l, sleeping) => {
            if (!sleeping)
                this._schedule(5);
        }, this);

        if (saved && this._restore(saved))
            this._schedule(Math.max(1, REFRESH_MINUTES * 60 - Math.floor(this._age())));
        else
            this._refresh();
    }

    snapshot() {
        return this._forecast ? {
            loc: this._loc,
            network: this._network,
            locatedAt: this._locatedAt,
            forecast: this._forecast,
            updatedAt: this._updatedAt,
        } : null;
    }

    // Mostra a previsão guardada; devolve true se ela ainda dispensa uma nova busca.
    _restore(saved) {
        this._loc = saved.loc;
        this._network = saved.network;
        this._locatedAt = saved.locatedAt;
        this._syncLocation();
        this._updatedAt = saved.updatedAt;
        if (this._age() >= STALE_MINUTES * 60)
            return false;
        this._forecast = saved.forecast;
        this._showForecast();
        return this._age() < FRESH_MINUTES * 60;
    }

    _buildPanel() {
        this._panelBox = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._icon = new St.Icon({icon_name: 'weather-few-clouds-symbolic', style_class: 'system-status-icon'});
        this._label = new St.Label({text: '--°', y_align: Clutter.ActorAlign.CENTER});
        this._hintBox = new St.BoxLayout({style_class: 'clima-hint', visible: false});
        this._hintLabel = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        this._hintBox.add_child(new St.Icon({
            icon_name: 'weather-showers-symbolic', style_class: 'system-status-icon',
        }));
        this._hintBox.add_child(this._hintLabel);
        this._panelBox.add_child(this._icon);
        this._panelBox.add_child(this._label);
        this._panelBox.add_child(this._hintBox);
        this.add_child(this._panelBox);
    }

    _buildPopup() {
        const content = column({style_class: 'clima-popup'});
        this.menu.box.add_child(content);

        // Cabeçalho
        const header = new St.BoxLayout({style_class: 'clima-header'});
        const text = column({x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._cityLabel = new St.Label({style_class: 'clima-city'});
        this._condLabel = new St.Label({text: 'Carregando…', opacity: DIM});
        text.add_child(this._cityLabel);
        text.add_child(this._condLabel);
        this._bigIcon = new St.Icon({
            icon_name: 'weather-few-clouds-symbolic', style_class: 'clima-big-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._bigTemp = new St.Label({text: '--°', style_class: 'clima-big', y_align: Clutter.ActorAlign.CENTER});
        header.add_child(text);
        header.add_child(this._bigIcon);
        header.add_child(this._bigTemp);
        content.add_child(header);

        // Tudo abaixo só aparece quando há previsão.
        this._details = column({style_class: 'clima-details', visible: false});
        content.add_child(this._details);

        const today = new St.BoxLayout();
        this._summaryLabel = new St.Label({style_class: 'clima-summary', x_expand: true});
        this._rangeLabel = new St.Label({opacity: DIM});
        this._detailLabel = new St.Label({style_class: 'clima-small', opacity: DIM, visible: false});
        const rain = column({x_expand: true});
        rain.add_child(this._summaryLabel);
        rain.add_child(this._detailLabel);
        today.add_child(rain);
        today.add_child(this._rangeLabel);
        this._details.add_child(today);

        // Gráfico: linha de temperatura e barras de chance de chuva
        const hours = column();
        this._chart = new St.DrawingArea({style_class: 'clima-chart', x_expand: true});
        this._chart.connect('repaint', area => this._drawChart(area));
        hours.add_child(this._chart);

        const row = evenRow();
        this._pointViews = [];
        for (let i = 0; i < POINTS; i++) {
            const col = column({x_expand: true, style_class: 'clima-column'});
            const rain = centered(St.Label, {style_class: 'clima-small'});
            const icon = centered(St.Icon, {style_class: 'clima-icon'});
            const hour = centered(St.Label, {style_class: 'clima-small', opacity: DIM});
            col.add_child(rain);
            col.add_child(icon);
            col.add_child(hour);
            row.add_child(col);
            this._pointViews.push({rain, icon, hour});
        }
        hours.add_child(row);
        this._details.add_child(hours);

        // Próximos dias
        const days = evenRow({style_class: 'clima-days'});
        this._dayViews = [];
        for (let i = 0; i < DAYS; i++) {
            const col = column({x_expand: true, style_class: 'clima-column'});
            const name = centered(St.Label, {style_class: 'clima-small', opacity: DIM});
            const line = centered(St.BoxLayout, {style_class: 'clima-day'});
            const icon = new St.Icon({style_class: 'clima-icon'});
            const max = new St.Label({y_align: Clutter.ActorAlign.CENTER});
            const min = new St.Label({y_align: Clutter.ActorAlign.CENTER, opacity: DIM});
            line.add_child(icon);
            line.add_child(max);
            line.add_child(min);
            col.add_child(name);
            col.add_child(line);
            days.add_child(col);
            this._dayViews.push({name, icon, max, min});
        }
        this._details.add_child(days);

        // Rodapé
        const footer = new St.BoxLayout();
        this._statusLabel = new St.Label({
            style_class: 'clima-small', opacity: DIM, x_expand: true, y_align: Clutter.ActorAlign.CENTER,
        });
        const refresh = new St.Button({
            style_class: 'icon-button flat clima-refresh',
            icon_name: 'view-refresh-symbolic',
            accessible_name: 'Atualizar agora',
            can_focus: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        refresh.connect('clicked', () => this._refresh());
        footer.add_child(this._statusLabel);
        footer.add_child(refresh);
        content.add_child(footer);

        this._buildLocationMenu();
    }

    _buildLocationMenu() {
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._locMenu = new PopupMenu.PopupSubMenuMenuItem('Localização');
        this.menu.addMenuItem(this._locMenu);

        this._autoItem = new PopupMenu.PopupSwitchMenuItem('Automática', this._loc.mode === 'auto');
        this._autoItem.connect('toggled', (_i, auto) => this._setAuto(auto));
        this._locMenu.menu.addMenuItem(this._autoItem);

        this._forgetItem = new PopupMenu.PopupMenuItem('Esquecer a cidade desta rede');
        this._forgetItem.connect('activate', () => {
            delete this._networks[this._network];
            this._setLocation(autoLocation());
        });
        this._locMenu.menu.addMenuItem(this._forgetItem);

        this._locEntry = new St.Entry({
            style_class: 'clima-search',
            primary_icon: new St.Icon({icon_name: 'edit-find-symbolic', style_class: 'popup-menu-icon'}),
            x_expand: true,
            can_focus: true,
        });
        this._locEntry.clutter_text.connect('activate', () => this._searchCity());
        const searchItem = new PopupMenu.PopupBaseMenuItem({activate: false, hover: false, can_focus: false});
        searchItem.add_child(this._locEntry);
        this._locMenu.menu.addMenuItem(searchItem);
    }

    // ---------- Localização ----------

    _syncLocation() {
        const auto = this._loc.mode === 'auto';
        const learned = auto && !!this._loc.learned;
        this._cityLabel.text = this._loc.city;
        this._locMenu.label.text = auto ? 'Localização automática' : 'Localização fixa';
        this._autoItem.setToggleState(auto);
        this._forgetItem.visible = learned;
        this._locEntry.hint_text = auto ? 'Cidade errada? Corrija aqui…' : 'Buscar cidade…';
    }

    _setAuto(auto) {
        if (auto)
            this._setLocation(autoLocation());
        else if (hasCoords(this._loc))
            this._setLocation({...this._loc, mode: 'fixed', learned: undefined});
        else
            this._syncLocation();   // ainda não há cidade para fixar
    }

    // No automático, escolher uma cidade corrige a rede atual; no fixo, troca a cidade fixa.
    async _chooseCity(place) {
        const network = this._loc.mode === 'auto' ? await currentNetwork(null) : null;
        if (network) {
            this._networks[network] = place;
            this._setLocation(autoLocation());
        } else {
            this._setLocation({mode: 'fixed', ...place});
        }
    }

    _setLocation(loc) {
        this._searchCancellable?.cancel();
        this._loc = loc;
        this._locatedAt = null;
        saveConfig(this._configPath, loc, this._networks);
        this._syncLocation();
        this._setLocResults([]);
        this._locEntry.set_text('');
        // A previsão exibida é da cidade anterior.
        this._forecast = null;
        this._updatedAt = 0;
        this._details.hide();
        this._hintBox.hide();
        this._label.text = '--°';
        this._bigTemp.text = '--°';
        this._condLabel.text = 'Carregando…';
        this._refresh();
    }

    // Cada resultado é {text, place}; sem place, é só uma mensagem.
    _setLocResults(results) {
        this._locResults.forEach(it => it.destroy());
        this._locResults = results.map(({text, place}) => {
            const item = new PopupMenu.PopupMenuItem(text, {reactive: !!place});
            if (place)
                item.connect('activate', () => this._chooseCity(place));
            this._locMenu.menu.addMenuItem(item);
            return item;
        });
    }

    async _searchCity() {
        const query = this._locEntry.get_text().trim();
        if (!query)
            return;
        this._searchCancellable?.cancel();
        const cancellable = this._searchCancellable = new Gio.Cancellable();
        this._setLocResults([{text: 'Buscando…'}]);
        try {
            const json = await this._fetchJson('https://geocoding-api.open-meteo.com/v1/search' +
                `?name=${encodeURIComponent(query)}&count=8&language=pt&format=json`, cancellable);
            const found = (json.results ?? []).map(r => {
                const city = [r.name, r.admin1].filter(Boolean).join(', ');
                return {
                    text: r.country ? `${city} — ${r.country}` : city,
                    place: {
                        city,
                        latitude: r.latitude, longitude: r.longitude,
                        timezone: r.timezone || 'auto',
                    },
                };
            });
            this._setLocResults(found.length ? found : [{text: 'Cidade não encontrada'}]);
        } catch (e) {
            if (cancellable.is_cancelled())
                return;
            console.warn(`[clima-barra] busca de cidade: ${e.message}`);
            this._setLocResults([{text: 'Não foi possível buscar. Verifique a conexão.'}]);
        }
    }

    async _locate(cancellable) {
        const network = await currentNetwork(cancellable);
        cancellable.set_error_if_cancelled();
        if (hasCoords(this._networks[network])) {
            this._loc = {mode: 'auto', learned: true, ...this._networks[network]};
            this._network = network;
            this._syncLocation();
            return;
        }

        const now = GLib.get_monotonic_time() / 1e6;
        if (network === this._network && this._locatedAt !== null && now - this._locatedAt < LOCATE_MIN_MINUTES * 60)
            return;
        for (const src of GEO_SOURCES) {
            try {
                const info = src.parse(await this._fetchJson(src.url, cancellable));
                if (!hasCoords(info))
                    throw new Error('resposta sem coordenadas');
                this._loc = {mode: 'auto', ...info, city: info.city || 'Localização aproximada'};
                this._locatedAt = now;
                this._network = network;
                this._syncLocation();
                return;
            } catch (e) {
                if (cancellable.is_cancelled())
                    throw e;
                console.warn(`[clima-barra] falha ao localizar via ${src.name}: ${e.message}`);
            }
        }
        // Sem detecção nova, a última posição conhecida ainda serve.
        if (!hasCoords(this._loc))
            throw new Error('localização indisponível');
    }

    // ---------- Atualização ----------

    _age() {
        return Date.now() / 1000 - this._updatedAt;
    }

    _schedule(seconds) {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
            this._timer = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _fetchJson(url, cancellable) {
        const msg = Soup.Message.new('GET', url);
        const bytes = await this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, cancellable);
        cancellable.set_error_if_cancelled();
        if (msg.get_status() !== Soup.Status.OK)
            throw new Error(`HTTP ${msg.get_status()}`);
        return JSON.parse(new TextDecoder().decode(bytes.get_data()));
    }

    // Uma nova atualização sempre substitui a que estiver em andamento.
    async _refresh() {
        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();
        this._statusLabel.text = 'Atualizando…';
        try {
            if (this._loc.mode === 'auto')
                await this._locate(cancellable);
            const {latitude, longitude, timezone} = this._loc;
            const json = await this._fetchJson('https://api.open-meteo.com/v1/forecast' +
                `?latitude=${latitude}&longitude=${longitude}` +
                '&current=temperature_2m,apparent_temperature,weather_code,is_day' +
                '&hourly=temperature_2m,precipitation_probability,precipitation,weather_code,is_day' +
                '&daily=weather_code,temperature_2m_max,temperature_2m_min' +
                `&timezone=${encodeURIComponent(timezone)}&timeformat=unixtime&forecast_days=${DAYS + 1}`,
            cancellable);
            const now = Math.floor(Date.now() / 1000);
            this._forecast = parseForecast(json, now);
            this._updatedAt = now;
            this._failures = 0;
            this._showForecast();
        } catch (e) {
            if (cancellable.is_cancelled())
                return;
            console.warn(`[clima-barra] erro ao atualizar: ${e.message}`);
            this._failures++;
            this._showFailure();
        }
        this._cancellable = null;
        // Após falha, tenta em 1, 2, 4, 8… minutos, até o intervalo normal.
        this._schedule(60 * (this._failures
            ? Math.min(2 ** (this._failures - 1), REFRESH_MINUTES)
            : REFRESH_MINUTES));
    }

    _updatedText() {
        const at = GLib.DateTime.new_from_unix_local(this._updatedAt);
        const today = GLib.DateTime.new_now_local().format('%F') === at.format('%F');
        return at.format(today ? '%H:%M' : '%d/%m %H:%M');
    }

    _showFailure() {
        if (this._forecast) {
            this._statusLabel.text = `Sem conexão · dados de ${this._updatedText()}`;
            if (this._age() >= STALE_MINUTES * 60) {
                this._panelBox.opacity = 128;
                this._hintBox.hide();
            }
        } else {
            this._panelBox.opacity = 128;
            this._condLabel.text = 'Previsão indisponível';
            this._statusLabel.text = 'Sem conexão · nova tentativa em instantes';
        }
    }

    _showForecast() {
        const f = this._forecast;
        this._panelBox.opacity = 255;
        this._icon.icon_name = f.icon;
        this._label.text = `${f.temp}°`;
        this._hintBox.visible = f.hint !== null;
        this._hintLabel.text = f.hint ?? '';
        this.accessible_name = `Clima: ${f.temp} graus, ${f.condition}. ${[f.summary, f.detail].filter(Boolean).join('. ')}`;

        this._bigIcon.icon_name = f.icon;
        this._bigTemp.text = `${f.temp}°`;
        this._condLabel.text = f.feels === f.temp
            ? f.condition : `${f.condition} · sensação ${f.feels}°`;
        this._summaryLabel.text = f.summary;
        this._detailLabel.text = f.detail ?? '';
        this._detailLabel.visible = f.detail !== null;
        this._rangeLabel.text = `↑ ${f.max}°  ↓ ${f.min}°`;

        f.points.forEach((p, i) => {
            const v = this._pointViews[i];
            v.rain.text = p.rain >= 10 ? `${p.rain}%` : ' ';
            v.icon.icon_name = p.icon;
            v.hour.text = p.label;
        });
        f.days.forEach((d, i) => {
            const v = this._dayViews[i];
            v.name.text = d.label;
            v.icon.icon_name = d.icon;
            v.max.text = `${d.max}°`;
            v.min.text = `${d.min}°`;
        });

        this._statusLabel.text = `Atualizado às ${this._updatedText()} · Open-Meteo`;
        this._details.show();
        this._chart.queue_repaint();
    }

    _drawChart(area) {
        const cr = area.get_context();
        const points = this._forecast?.points;
        if (!points) {
            cr.$dispose();
            return;
        }
        const [w, h] = area.get_surface_size();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;

        // Cores e fonte vêm do tema do Shell.
        const node = area.get_theme_node();
        const fg = node.get_foreground_color();
        const [hasAccent, accent] = node.lookup_color('-clima-rain-color', false);
        const setColor = (c, alpha) => cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, alpha);

        const colW = w / points.length;
        const xs = points.map((_, i) => colW * (i + 0.5));
        const line = area.create_pango_layout('0°');
        line.set_font_description(node.get_font());
        const textH = line.get_pixel_size()[1];

        // Barras: chance de chuva (0-100%)
        const barW = colW * 0.5;
        const radius = 4 * scale;
        points.forEach((p, i) => {
            const bh = h * p.rain / 100;
            if (p.rain < 10)
                return;
            const x = xs[i] - barW / 2, y = h - bh, r = Math.min(radius, bh);
            setColor(hasAccent ? accent : fg, hasAccent ? 0.55 : 0.25);
            cr.newPath();
            cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
            cr.arc(x + barW - r, y + r, r, 1.5 * Math.PI, 2 * Math.PI);
            cr.lineTo(x + barW, h);
            cr.lineTo(x, h);
            cr.closePath();
            cr.fill();
        });

        // Linha de base
        setColor(fg, 0.15);
        cr.setLineWidth(scale);
        cr.moveTo(0, h - scale / 2);
        cr.lineTo(w, h - scale / 2);
        cr.stroke();

        // Linha: temperatura (variações pequenas não ocupam a altura toda)
        const temps = points.map(p => p.temp);
        const mid = (Math.min(...temps) + Math.max(...temps)) / 2;
        const span = Math.max(4, Math.max(...temps) - Math.min(...temps));
        const top = textH + 8 * scale, bottom = h - 12 * scale;
        const ys = temps.map(t => (top + bottom) / 2 - (bottom - top) * (t - mid) / span);

        setColor(fg, 1);
        cr.setLineWidth(2 * scale);
        xs.forEach((x, i) => i === 0 ? cr.moveTo(x, ys[i]) : cr.lineTo(x, ys[i]));
        cr.stroke();

        points.forEach((p, i) => {
            cr.newPath();
            cr.arc(xs[i], ys[i], 3 * scale, 0, 2 * Math.PI);
            cr.fill();
            line.set_text(`${Math.round(p.temp)}°`, -1);
            cr.moveTo(xs[i] - line.get_pixel_size()[0] / 2, ys[i] - textH - 5 * scale);
            PangoCairo.show_layout(cr, line);
        });

        cr.$dispose();
    }

    _onDestroy() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._cancellable?.cancel();
        this._searchCancellable?.cancel();
        this._monitor.disconnectObject(this);
        getLoginManager().disconnectObject(this);
        this._session.abort();
        super._onDestroy();
    }
});

// Espaço vazio que mantém o relógio no centro da tela, como na tela de bloqueio.
// Compensa a largura do clima e também a dock: o GNOME centraliza a barra na área livre,
// sem a dock. É calculado na mesma passada de layout, para o relógio não se mover
// nem por um quadro.
const CenteringSpacer = GObject.registerClass(
class CenteringSpacer extends St.Widget {
    _init(source, sourceOnLeft) {
        super._init();
        this._source = source;
        this._sign = sourceOnLeft ? 1 : -1;
        source.connectObject('queue-relayout', () => this.queue_relayout(), this);
        global.display.connectObject('workareas-changed', () => this.queue_relayout(), this);
    }

    // O mesmo deslocamento que Panel.vfunc_allocate aplica ao centro da barra.
    _dockOffset() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return 0;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        return 2 * (area.x - monitor.x) + area.width - monitor.width;
    }

    vfunc_get_preferred_width(forHeight) {
        const width = this._source.visible ? this._source.get_preferred_width(forHeight)[1] : 0;
        const size = Math.max(0, width + this._sign * this._dockOffset());
        return [size, size];
    }

    vfunc_get_preferred_height() {
        return [0, 0];
    }
});

export default class ClimaBarraExtension extends Extension {
    enable() {
        // O GNOME desativa a extensão ao bloquear a tela; this._saved traz a última previsão de volta.
        this._indicator = new ClimaIndicator(
            GLib.build_filenamev([this.path, 'config.json']), this._saved);
        this._saved = null;

        if (PANEL_BOX === 'center') {
            this._spacer = new CenteringSpacer(this._indicator.container, PANEL_INDEX === 0);
            if (PANEL_INDEX === 0)
                Main.panel._centerBox.add_child(this._spacer);
            else
                Main.panel._centerBox.insert_child_at_index(this._spacer, 0);
        }
        Main.panel.addToStatusArea(this.uuid, this._indicator,
            PANEL_INDEX + (this._spacer && PANEL_INDEX > 0 ? 1 : 0), PANEL_BOX);
    }

    disable() {
        this._saved = this._indicator?.snapshot() ?? null;
        this._spacer?.destroy();
        this._spacer = null;
        this._indicator?.destroy();
        this._indicator = null;
    }
}
