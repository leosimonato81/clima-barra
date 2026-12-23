// Clima na Barra - extensão GNOME Shell
// Dados: Open-Meteo (https://open-meteo.com) - sem chave de API.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Cairo from 'cairo';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

// ======== CONFIGURAÇÃO ========
// Cidade/coords vêm do config.json (criado pelo instalar.sh). Valores padrão:
const DEFAULTS = {
    city: 'Rosana, SP',
    latitude: -22.5797,
    longitude: -53.0592,
    timezone: 'America/Sao_Paulo',
};
let CITY, LATITUDE, LONGITUDE, TIMEZONE;
const REFRESH_MINUTES = 15;
const HOURS = [0, 4, 8, 12, 16, 20];   // 6 pontos por dia
// Posição na barra: 'center' (ao lado do relógio), 'right' ou 'left'
const PANEL_BOX = 'center';
const PANEL_INDEX = 1;
// ==============================

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

const COL_W = 64;
const CHART_W = COL_W * HOURS.length;
const CHART_H = 170;

function weatherInfo(code, isDay = true) {
    const d = isDay;
    if (code === 0) return [d ? 'weather-clear-symbolic' : 'weather-clear-night-symbolic', 'Céu limpo'];
    if (code === 1) return [d ? 'weather-clear-symbolic' : 'weather-clear-night-symbolic', 'Predomínio de sol'];
    if (code === 2) return [d ? 'weather-few-clouds-symbolic' : 'weather-few-clouds-night-symbolic', 'Parcialmente nublado'];
    if (code === 3) return ['weather-overcast-symbolic', 'Nublado'];
    if (code === 45 || code === 48) return ['weather-fog-symbolic', 'Neblina'];
    if (code >= 51 && code <= 57) return ['weather-showers-scattered-symbolic', 'Garoa'];
    if (code === 61 || code === 80) return ['weather-showers-scattered-symbolic', 'Chuva fraca'];
    if ((code >= 63 && code <= 67) || code === 81 || code === 82) return ['weather-showers-symbolic', 'Chuva'];
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ['weather-snow-symbolic', 'Neve'];
    if (code >= 95) return ['weather-storm-symbolic', 'Tempestade'];
    return ['weather-severe-alert-symbolic', 'Desconhecido'];
}

const ClimaIndicator = GObject.registerClass(
class ClimaIndicator extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Clima na Barra');
        this._session = new Soup.Session({timeout: 20});
        this._data = null;

        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._icon = new St.Icon({icon_name: 'weather-few-clouds-symbolic', style_class: 'system-status-icon'});
        this._label = new St.Label({text: '--°', y_align: Clutter.ActorAlign.CENTER, style_class: 'clima-label'});
        box.add_child(this._icon);
        box.add_child(this._label);
        this.add_child(box);

        this._buildPopup();

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) this._refresh();
        });

        this._refresh();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_MINUTES * 60, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _buildPopup() {
        const item = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        const vbox = new St.BoxLayout({vertical: true, style_class: 'clima-popup'});
        item.add_child(vbox);

        // Cabeçalho
        const header = new St.BoxLayout();
        const hText = new St.BoxLayout({vertical: true, x_expand: true});
        this._cityLabel = new St.Label({text: CITY, style_class: 'clima-city'});
        this._condLabel = new St.Label({text: 'Carregando…', style_class: 'clima-sub'});
        hText.add_child(this._cityLabel);
        hText.add_child(this._condLabel);
        this._bigIcon = new St.Icon({icon_name: 'weather-few-clouds-symbolic', icon_size: 40});
        this._bigTemp = new St.Label({text: '--°', style_class: 'clima-big', y_align: Clutter.ActorAlign.CENTER});
        header.add_child(hText);
        header.add_child(this._bigIcon);
        header.add_child(this._bigTemp);
        vbox.add_child(header);

        // Máx / mín / chuva
        const mm = new St.BoxLayout({style: 'padding: 6px 0;'});
        this._maxLabel = new St.Label({text: '▲ --°', style_class: 'clima-max'});
        this._minLabel = new St.Label({text: '▼ --°', style_class: 'clima-min'});
        this._rainLabel = new St.Label({text: '☂ --%', style_class: 'clima-rain'});
        mm.add_child(this._maxLabel);
        mm.add_child(this._minLabel);
        mm.add_child(this._rainLabel);
        vbox.add_child(mm);

        // Gráfico
        this._chart = new St.DrawingArea({width: CHART_W, height: CHART_H});
        this._chart.connect('repaint', area => this._drawChart(area));
        vbox.add_child(this._chart);

        // Ícones + horas
        const row = new St.BoxLayout();
        this._colIcons = [];
        for (const h of HOURS) {
            const col = new St.BoxLayout({vertical: true, width: COL_W});
            const ic = new St.Icon({icon_name: 'weather-few-clouds-symbolic', icon_size: 20, x_align: Clutter.ActorAlign.CENTER});
            const lb = new St.Label({text: `${String(h).padStart(2, '0')}h`, style_class: 'clima-hour', x_align: Clutter.ActorAlign.CENTER});
            col.add_child(ic);
            col.add_child(lb);
            row.add_child(col);
            this._colIcons.push(ic);
        }
        vbox.add_child(row);

        this._updatedLabel = new St.Label({text: '', style_class: 'clima-updated'});
        vbox.add_child(this._updatedLabel);

        this.menu.addMenuItem(item);
    }

    async _refresh() {
        if (this._busy) return;
        this._busy = true;
        const url = 'https://api.open-meteo.com/v1/forecast' +
            `?latitude=${LATITUDE}&longitude=${LONGITUDE}` +
            '&current=temperature_2m,weather_code,is_day' +
            '&hourly=temperature_2m,precipitation_probability,weather_code' +
            '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
            `&timezone=${encodeURIComponent(TIMEZONE)}&forecast_days=1`;
        try {
            const msg = Soup.Message.new('GET', url);
            const bytes = await this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, null);
            if (msg.get_status() !== Soup.Status.OK)
                throw new Error(`HTTP ${msg.get_status()}`);
            const json = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            this._update(json);
        } catch (e) {
            console.warn(`[clima-barra] erro: ${e.message}`);
            if (!this._data) this._label.text = '?';
            this._updatedLabel.text = `Erro ao atualizar: ${e.message}`;
        } finally {
            this._busy = false;
        }
    }

    _update(json) {
        const cur = json.current;
        const [icon, desc] = weatherInfo(cur.weather_code, cur.is_day === 1);
        const t = Math.round(cur.temperature_2m);
        this._icon.icon_name = icon;
        this._label.text = `${t}°`;
        this._bigIcon.icon_name = icon;
        this._bigTemp.text = `${t}°C`;
        this._condLabel.text = desc;

        const d = json.daily;
        this._maxLabel.text = `▲ Máx ${Math.round(d.temperature_2m_max[0])}°`;
        this._minLabel.text = `▼ Mín ${Math.round(d.temperature_2m_min[0])}°`;
        this._rainLabel.text = `☂ até ${d.precipitation_probability_max[0] ?? 0}%`;

        const hr = json.hourly;
        this._data = HOURS.map(h => ({
            hour: h,
            temp: hr.temperature_2m[h],
            rain: hr.precipitation_probability[h] ?? 0,
            code: hr.weather_code[h],
        }));
        this._data.forEach((p, i) => {
            this._colIcons[i].icon_name = weatherInfo(p.code, p.hour >= 6 && p.hour < 19)[0];
        });

        const now = GLib.DateTime.new_now_local();
        this._updatedLabel.text = `Atualizado às ${now.format('%H:%M')} · Open-Meteo`;
        this._chart.queue_repaint();
    }

    _drawChart(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        if (!this._data) {
            cr.$dispose();
            return;
        }
        const top = 22, bottom = 18;
        const plotH = h - top - bottom;
        const xs = this._data.map((_, i) => COL_W * (i + 0.5));

        cr.selectFontFace('Sans', Cairo.FontSlant.NORMAL, Cairo.FontWeight.BOLD);

        // Linha de base
        cr.setSourceRGBA(1, 1, 1, 0.15);
        cr.setLineWidth(1);
        cr.moveTo(0, top + plotH + 0.5);
        cr.lineTo(w, top + plotH + 0.5);
        cr.stroke();

        // Barras: chance de chuva (0-100%)
        const barW = COL_W * 0.5;
        this._data.forEach((p, i) => {
            const bh = plotH * (p.rain / 100);
            cr.setSourceRGBA(0.39, 0.71, 0.96, 0.45);
            cr.rectangle(xs[i] - barW / 2, top + plotH - bh, barW, bh);
            cr.fill();
            cr.setSourceRGBA(0.56, 0.79, 0.98, 1);
            cr.setFontSize(11);
            const txt = `${p.rain}%`;
            const ext = cr.textExtents(txt);
            cr.moveTo(xs[i] - ext.width / 2, h - 4);
            cr.showText(txt);
        });

        // Linha: temperatura
        const temps = this._data.map(p => p.temp);
        let tMin = Math.min(...temps), tMax = Math.max(...temps);
        if (tMax - tMin < 4) { const m = (tMax + tMin) / 2; tMin = m - 2; tMax = m + 2; }
        const ty = t => top + 10 + (plotH - 30) * (1 - (t - tMin) / (tMax - tMin));

        cr.setSourceRGBA(1, 0.54, 0.40, 1);
        cr.setLineWidth(2.5);
        this._data.forEach((p, i) => {
            if (i === 0) cr.moveTo(xs[i], ty(p.temp));
            else cr.lineTo(xs[i], ty(p.temp));
        });
        cr.stroke();

        this._data.forEach((p, i) => {
            const y = ty(p.temp);
            cr.setSourceRGBA(1, 0.54, 0.40, 1);
            cr.arc(xs[i], y, 4, 0, 2 * Math.PI);
            cr.fill();
            cr.setSourceRGBA(1, 1, 1, 0.95);
            cr.setFontSize(12);
            const txt = `${Math.round(p.temp)}°`;
            const ext = cr.textExtents(txt);
            cr.moveTo(xs[i] - ext.width / 2, y - 9);
            cr.showText(txt);
        });

        cr.$dispose();
    }

    destroy() {
        if (this._timer) {
            GLib.source_remove(this._timer);
            this._timer = null;
        }
        this._session?.abort();
        this._session = null;
        super.destroy();
    }
});

function loadConfig(dir) {
    let cfg = {...DEFAULTS};
    try {
        const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([dir, 'config.json']));
        cfg = {...cfg, ...JSON.parse(new TextDecoder().decode(bytes))};
    } catch (e) {
        console.log(`[clima-barra] usando config padrão (${e.message})`);
    }
    CITY = cfg.city;
    LATITUDE = cfg.latitude;
    LONGITUDE = cfg.longitude;
    TIMEZONE = cfg.timezone;
}

export default class ClimaBarraExtension extends Extension {
    enable() {
        loadConfig(this.path);
        this._indicator = new ClimaIndicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator, PANEL_INDEX, PANEL_BOX);
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
