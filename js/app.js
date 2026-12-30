import { ShoulderScene3D } from './scene3d.js?v=2.0.1';

const MOVEMENT_URLS = {
  overhead: './data/overhead_shoulder.json',
  bench_press: './data/bench_press_shoulder.json',
};

class KineCoachApp {
  constructor() {
    this.currentMovementId = 'overhead';
    this._targetMovementId = 'overhead';
    this._switchSeq = 0;
    this.datasets = {};
    this.data = null;
    this.scene3d = null;

    this.structureMap = new Map();
    this.layerMap = new Map();
    this.presetMap = new Map();
    this.rootCauseMap = new Map();

    // Wizard & UI State
    this.currentStepIndex = 0; // 0..5 = wizardSteps, 6 = report
    this.selectedRedFlags = new Set();
    this.selections = new Map(); // groupId -> Set<optionId>
    this.isReportMode = false;
    this.activeSheetTab = 'wizard';

    this._toastTimer = null;
    this._cacheDom();
  }

  _cacheDom() {
    this.dom = {
      appShell: document.getElementById('app-shell'),
      appTitle: document.getElementById('app-title'),
      appSubtitle: document.getElementById('app-subtitle'),
      appVersion: document.getElementById('app-version'),
      disclaimerFooter: document.getElementById('disclaimer-footer'),
      btnResetAll: document.getElementById('btn-reset-all'),
      movementSwitcher: document.getElementById('movement-switcher'),

      presetPills: document.getElementById('preset-pills'),
      presetSummary: document.getElementById('preset-summary'),
      sceneContainer: document.getElementById('scene-container'),
      hudLabelsLayer: document.getElementById('hud-labels-layer'),
      hudAngleLabel: document.getElementById('hud-angle-label'),
      hudAngleValue: document.getElementById('hud-angle-value'),
      hudRhythm: document.getElementById('hud-rhythm'),
      hudZoneBadge: document.getElementById('hud-zone-badge'),
      hudHoverChip: document.getElementById('hud-hover-chip'),

      btnToggleSilhouette: document.getElementById('btn-toggle-silhouette'),
      btnToggleLabels: document.getElementById('btn-toggle-labels'),
      btnExpand3d: document.getElementById('btn-expand-3d'),
      cameraToolbar: document.getElementById('camera-toolbar'),

      sliderLabel: document.getElementById('slider-label'),
      zoneBands: document.getElementById('zone-bands'),
      angleSlider: document.getElementById('angle-slider'),
      sliderTicks: document.getElementById('slider-ticks'),
      sliderAngleLabel: document.getElementById('slider-angle-label'),
      driftIndicator: document.getElementById('drift-indicator'),
      btnPlay: document.getElementById('btn-play'),
      playIcon: document.getElementById('play-icon'),
      playLabel: document.getElementById('play-label'),
      btnSlowmo: document.getElementById('btn-slowmo'),
      btnResetView: document.getElementById('btn-reset-view'),

      sheetTabs: document.getElementById('sheet-tabs'),
      sheetContent: document.getElementById('sheet-content'),
      tabWizard: document.getElementById('tab-wizard'),
      tabLayers: document.getElementById('tab-layers'),
      tabDetail: document.getElementById('tab-detail'),
      btnBackToLayers: document.getElementById('btn-back-to-layers'),
      btnBackToWizard: document.getElementById('btn-back-to-wizard'),

      btnClearFocus: document.getElementById('btn-clear-focus'),
      layerToggles: document.getElementById('layer-toggles'),
      structureChips: document.getElementById('structure-chips'),

      detailEmpty: document.getElementById('detail-empty'),
      detailContent: document.getElementById('detail-content'),
      detailLayerBadge: document.getElementById('detail-layer-badge'),
      detailTitle: document.getElementById('detail-title'),
      detailAngles: document.getElementById('detail-angles'),
      detailRole: document.getElementById('detail-role'),
      detailComp: document.getElementById('detail-comp'),
      detailPain: document.getElementById('detail-pain'),
      detailScript: document.getElementById('detail-script'),

      wizardProgress: document.getElementById('wizard-progress'),
      wizardBody: document.getElementById('wizard-body'),
      wizardFooter: document.getElementById('wizard-footer'),
      btnPrevStep: document.getElementById('btn-prev-step'),
      btnNextStep: document.getElementById('btn-next-step'),
      wizardFooterStatus: document.getElementById('wizard-footer-status'),
      toast: document.getElementById('toast'),
    };
  }

  async _loadDataset(movementId) {
    if (this.datasets[movementId]) return this.datasets[movementId];
    const url = MOVEMENT_URLS[movementId];
    if (!url) throw new Error(`Unknown movementId: ${movementId}`);
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} loading ${url}`);
    }
    const json = await res.json();
    this.datasets[movementId] = json;
    return json;
  }

  async init() {
    try {
      this.data = await this._loadDataset(this.currentMovementId);
      this._indexData();
      this._hydrateMeta();
      this._renderSliderMeta();
      this._initScene();
      this._renderPresets();
      this._renderLayersAndChips();
      this._bindControls();
      this._renderWizardProgress();
      this._renderWizardBody();

      const defaultId = this._getDefaultPresetId();
      const defaultPreset = this.presetMap.get(defaultId) || this.data.presets[0];
      if (defaultPreset) {
        this.applyPreset(defaultPreset.id);
      }

      window.__kinecoach = {
        getSceneState: () => (this.scene3d ? this.scene3d.getState() : null),
        getCurrentMovement: () => this.currentMovementId,
        switchMovement: (id) => this.switchMovement(id),
        scene3d: this.scene3d,
      };
    } catch (err) {
      console.error('Failed to initialize KineCoach:', err);
      this.dom.wizardBody.innerHTML = `
        <div class="referral-card">
          <span class="referral-badge">資料載入錯誤</span>
          <h3>未能載入評估知識庫 (${this._escapeHtml(err.message)})</h3>
          <p>請確認 <code>data/</code> 資料檔已就緒，並透過本機伺服器 <code>python3 -m http.server</code> 開啟。</p>
          <button type="button" class="btn btn-primary" onclick="location.reload()">重新載入</button>
        </div>
      `;
    }
  }

  async switchMovement(movementId, force = false) {
    if (!MOVEMENT_URLS[movementId]) return;
    if (movementId === this._targetMovementId && !force && this.data && this.currentMovementId === movementId) {
      return;
    }

    const seq = ++this._switchSeq;
    this._targetMovementId = movementId;

    // Immediately reflect target movement pill so rapid clicks feel crisp
    this.dom.movementSwitcher.querySelectorAll('.movement-btn').forEach((btn) => {
      const active = btn.dataset.movement === movementId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    try {
      if (this.scene3d && this.scene3d.getState().isPlaying) {
        this.scene3d.pause();
        this._updatePlayButton(false);
      }

      const nextData = await this._loadDataset(movementId);
      if (seq !== this._switchSeq) return;

      this.currentMovementId = movementId;
      this.data = nextData;

      this._indexData();
      this._hydrateMeta();
      this._renderSliderMeta();
      this._renderPresets();
      this._renderLayersAndChips();

      // Reset wizard & detail state
      this.currentStepIndex = 0;
      this.selectedRedFlags.clear();
      this.selections.clear();
      this.isReportMode = false;

      if (this.scene3d) {
        this.scene3d.selectStructure(null);
        this.scene3d.setMovementMode(movementId, this.data.structures, this.data.layers);
        // Reset hidden layer state if switching
        for (const layer of this.data.layers || []) {
          this.scene3d.setLayerVisibility(layer.id, true);
        }
        this.scene3d.resetView();
        this._clearCameraToolbarActive();
      }
      this._handleSelectStructure(null, false);

      const defaultPreset = this.presetMap.get(this._getDefaultPresetId()) || this.data.presets[0];
      if (defaultPreset) {
        this.applyPreset(defaultPreset.id);
      }

      this._renderWizardProgress();
      this._renderWizardBody();
      this.setSheetTab('wizard');
      this.showToast(`已切換至：${this.data.meta?.title || movementId}`);
    } catch (err) {
      console.error('Failed to switch movement:', err);
      if (seq === this._switchSeq) {
        this._targetMovementId = this.currentMovementId;
        this.dom.movementSwitcher.querySelectorAll('.movement-btn').forEach((btn) => {
          const active = btn.dataset.movement === this.currentMovementId;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      }
      this.showToast(`切換失敗：${err.message}`);
    }
  }

  _getDefaultPresetId() {
    return this.data?.meta?.defaultPresetId || this.data?.presets?.[0]?.id;
  }

  _getBaselinePresetId() {
    return this.data?.meta?.baselinePresetId || this.data?.presets?.[this.data.presets.length - 1]?.id;
  }

  _getFaultPresetId() {
    return this.data?.meta?.faultPresetId || this._getDefaultPresetId();
  }

  _getBaselineHighlights() {
    if (Array.isArray(this.data?.meta?.baselineHighlights) && this.data.meta.baselineHighlights.length > 0) {
      return this.data.meta.baselineHighlights;
    }
    const basePreset = this.presetMap.get(this._getBaselinePresetId());
    return basePreset?.highlightStructures || [];
  }

  _getSliderUnit() {
    return this.data?.meta?.sliderUnit || (this.currentMovementId === 'bench_press' ? '%' : '°');
  }

  _indexData() {
    this.structureMap.clear();
    this.layerMap.clear();
    this.presetMap.clear();
    this.rootCauseMap.clear();

    for (const layer of this.data.layers || []) {
      this.layerMap.set(layer.id, layer);
    }
    for (const s of this.data.structures || []) {
      this.structureMap.set(s.id, s);
    }
    for (const p of this.data.presets || []) {
      this.presetMap.set(p.id, p);
    }
    for (const rc of this.data.rootCauses || []) {
      this.rootCauseMap.set(rc.id, rc);
    }
  }

  _hydrateMeta() {
    const meta = this.data.meta || {};
    if (meta.title) {
      this.dom.appTitle.textContent = meta.title;
      document.title = meta.title;
    }
    if (meta.subtitle) this.dom.appSubtitle.textContent = meta.subtitle;
    if (meta.version) this.dom.appVersion.textContent = `v${meta.version}`;
    if (meta.disclaimer) this.dom.disclaimerFooter.textContent = meta.disclaimer;
  }

  _renderSliderMeta() {
    const meta = this.data.meta || {};
    const min = Number(meta.sliderMin ?? 0);
    const max = Number(meta.sliderMax ?? (this.currentMovementId === 'bench_press' ? 100 : 180));
    const step = Number(meta.sliderStep ?? 1);
    const span = Math.max(1, max - min);
    const labelZh = meta.sliderLabelZh || '動作角度';
    const labelEn = meta.sliderLabelEn || '';

    this.dom.sliderLabel.innerHTML = `${this._escapeHtml(labelZh)} ${
      labelEn ? `<span class="en-sub">(${this._escapeHtml(labelEn)})</span>` : ''
    }`;
    this.dom.angleSlider.min = String(min);
    this.dom.angleSlider.max = String(max);
    this.dom.angleSlider.step = String(step);

    this.dom.hudAngleLabel.textContent =
      meta.movementId === 'bench_press' ? '週期進度' : '舉手角度';

    // Render zone bands + gradient track dynamically from meta.sliderBands
    const bands = meta.sliderBands || [];
    this.dom.zoneBands.innerHTML = '';
    const stops = [];
    for (const b of bands) {
      const leftPct = clampPct(((b.from - min) / span) * 100);
      const rightPct = clampPct(((b.to - min) / span) * 100);
      const widthPct = Math.max(0, rightPct - leftPct);

      let color = 'rgba(148, 163, 184, 0.28)';
      if (b.tone === 'painful') color = 'rgba(255, 45, 85, 0.52)';
      else if (b.tone === 'endrange') color = 'rgba(255, 123, 0, 0.52)';
      else if (b.tone === 'safe') color = 'rgba(0, 194, 255, 0.28)';

      stops.push(`${color} ${leftPct.toFixed(1)}%`, `${color} ${rightPct.toFixed(1)}%`);

      if (b.tone === 'painful' || b.tone === 'endrange') {
        const div = document.createElement('div');
        div.className = `zone-band zone-${b.tone}`;
        div.style.left = `${leftPct.toFixed(2)}%`;
        div.style.width = `${widthPct.toFixed(2)}%`;
        div.title = b.labelZh || b.badgeZh || '';
        div.innerHTML = `<span>${this._escapeHtml(b.badgeZh || '')}</span>`;
        this.dom.zoneBands.appendChild(div);
      }
    }
    if (stops.length > 0) {
      this.dom.angleSlider.style.background = `linear-gradient(90deg, ${stops.join(', ')})`;
    }

    // Render slider ticks dynamically from meta.sliderTicks
    const ticks = meta.sliderTicks || [];
    this.dom.sliderTicks.innerHTML = '';
    ticks.forEach((t, idx) => {
      const pct = clampPct(((t.value - min) / span) * 100);
      const sp = document.createElement('span');
      sp.textContent = t.label;
      if (idx === 0 && pct <= 2) {
        sp.style.left = '0%';
      } else if (idx === ticks.length - 1 && pct >= 98) {
        sp.style.right = '0%';
      } else {
        sp.style.left = `${pct.toFixed(2)}%`;
        sp.style.transform = 'translateX(-50%)';
      }
      this.dom.sliderTicks.appendChild(sp);
    });
  }

  _initScene() {
    this.scene3d = new ShoulderScene3D(
      this.dom.sceneContainer,
      this.data.structures,
      this.data.layers,
      {
        onSelectStructure: (structureId) => {
          this._handleSelectStructure(structureId, true);
        },
        onHoverStructure: (structureId) => {
          this._handleHoverStructure(structureId);
        },
        onAngleChange: (val, rhythm) => {
          this._syncAngleUI(val, rhythm);
        },
        onLabelsUpdate: (pins) => {
          this._renderCalloutPins(pins);
        },
      }
    );
    this.scene3d.setMovementMode(this.currentMovementId, this.data.structures, this.data.layers);
  }

  _renderPresets() {
    this.dom.presetPills.innerHTML = '';
    const baselineId = this._getBaselinePresetId();
    for (const preset of this.data.presets || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-pill';
      btn.dataset.preset = preset.id;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', 'false');

      const isSafe = preset.id === baselineId;
      btn.innerHTML = `
        <span class="preset-pill-main">${this._escapeHtml(preset.labelZh)}</span>
        <span class="preset-badge ${isSafe ? 'preset-badge-safe' : ''}">${this._escapeHtml(preset.badgeZh)}</span>
      `;
      btn.addEventListener('click', () => {
        if (this.scene3d && this.scene3d.getState().isPlaying) {
          this.scene3d.pause();
          this._updatePlayButton(false);
        }
        this.applyPreset(preset.id);
      });
      this.dom.presetPills.appendChild(btn);
    }
  }

  applyPreset(presetId) {
    const preset = this.presetMap.get(presetId);
    if (!preset || !this.scene3d) return;

    this.scene3d.setPreset(preset);
    this._updatePresetUI(preset);
    this._syncAngleUI(preset.defaultAngle, this.scene3d.getRhythm());
    this._syncChipStates();
  }

  _updatePresetUI(preset) {
    const buttons = this.dom.presetPills.querySelectorAll('.preset-pill');
    buttons.forEach((btn) => {
      const active = btn.dataset.preset === preset.id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    this.dom.presetSummary.textContent = preset.summaryZh || '';

    const drift = Number(preset.forwardDriftDeg || 0);
    const glide = Number(preset.anteriorGlideMm || 0);
    if (this.currentMovementId === 'bench_press') {
      if (glide > 0) {
        this.dom.driftIndicator.textContent = `前移 +${glide}mm · ${preset.elbowAbductionDeg || 88}°`;
        this.dom.driftIndicator.classList.remove('is-hidden');
      } else {
        this.dom.driftIndicator.classList.add('is-hidden');
      }
    } else if (drift > 5) {
      this.dom.driftIndicator.textContent = `前傾偏移 +${drift}°`;
      this.dom.driftIndicator.classList.remove('is-hidden');
    } else {
      this.dom.driftIndicator.classList.add('is-hidden');
    }
  }

  _syncAngleUI(val, rhythm) {
    const numVal = Math.round(Number(val) || 0);
    const unit = this._getSliderUnit();

    this.dom.angleSlider.value = String(numVal);
    this.dom.sliderAngleLabel.textContent = `${numVal}${unit}`;
    this.dom.hudAngleValue.textContent = `${numVal}${unit}`;

    const r = rhythm || (this.scene3d ? this.scene3d.getRhythm() : { stDeg: 0, ghDeg: numVal });
    if (r.mode === 'bench_press') {
      this.dom.hudRhythm.textContent = `外展 ${r.elbowAbductionDeg ?? 88}° · ST ${r.stDeg >= 0 ? '+' : ''}${r.stDeg}°`;
    } else {
      this.dom.hudRhythm.textContent = `ST ${r.stDeg}° : GH ${r.ghDeg}°`;
    }

    const badge = this.dom.hudZoneBadge;
    badge.classList.remove('is-painful', 'is-endrange', 'is-normal');

    // Data-driven zone badge matching meta.sliderBands + phaseLabelZh
    const bands = this.data?.meta?.sliderBands || [];
    const matchedBand = bands.find((b) => numVal >= b.from && numVal <= b.to);

    if (this.currentMovementId === 'bench_press') {
      badge.textContent = r.phaseLabelZh || matchedBand?.badgeZh || `${numVal}%`;
      if (matchedBand?.tone === 'painful') {
        badge.classList.add('is-painful');
      } else {
        badge.classList.add('is-normal');
      }
    } else {
      const comp = this.scene3d ? this.scene3d.getCompensation() : {};
      if (matchedBand?.tone === 'painful') {
        badge.textContent = matchedBand.badgeZh || r.phaseLabelZh || '';
        badge.classList.add('is-painful');
      } else if (matchedBand?.tone === 'endrange') {
        badge.textContent = comp.forwardDriftDeg >= 10 ? '末端前傾卡區' : (matchedBand.badgeZh || '末端高舉區');
        badge.classList.add(comp.forwardDriftDeg >= 10 ? 'is-endrange' : 'is-normal');
      } else {
        badge.textContent = matchedBand?.badgeZh || r.phaseLabelZh || '';
        badge.classList.add('is-normal');
      }
    }
  }

  _renderLayersAndChips() {
    this.dom.layerToggles.innerHTML = '';
    for (const layer of this.data.layers || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'layer-toggle-btn';
      btn.dataset.layer = layer.id;
      btn.setAttribute('aria-pressed', 'true');
      btn.title = layer.descriptionZh;
      const safeColor = this._escapeHtml(layer.color);
      btn.innerHTML = `
        <span class="layer-dot" style="color: ${safeColor}; background: ${safeColor};"></span>
        <span class="layer-toggle-text">
          <span>${this._escapeHtml(layer.nameZh)}</span>
          <span class="layer-toggle-en">${this._escapeHtml(layer.nameEn)}</span>
        </span>
      `;
      btn.addEventListener('click', () => {
        if (!this.scene3d) return;
        const hidden = this.scene3d.getState().hiddenLayers.includes(layer.id);
        const nextVisible = hidden;
        this.scene3d.setLayerVisibility(layer.id, nextVisible);
        btn.classList.toggle('is-hidden-layer', !nextVisible);
        btn.setAttribute('aria-pressed', nextVisible ? 'true' : 'false');
        this._syncChipStates();
      });
      this.dom.layerToggles.appendChild(btn);
    }

    this.dom.structureChips.innerHTML = '';
    for (const s of this.data.structures || []) {
      const layer = this.layerMap.get(s.layer);
      const color = this._escapeHtml(layer ? layer.color : '#f4ebd9');
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'structure-chip';
      chip.dataset.structure = s.id;
      chip.dataset.layer = s.layer;
      chip.innerHTML = `
        <span class="chip-dot" style="background: ${color};"></span>
        <span>${this._escapeHtml(s.nameZh)}</span>
      `;
      chip.addEventListener('click', () => {
        if (!this.scene3d) return;
        if (this.scene3d.getState().hiddenLayers.includes(s.layer)) {
          this.scene3d.setLayerVisibility(s.layer, true);
          const layerBtn = this.dom.layerToggles.querySelector(`[data-layer="${s.layer}"]`);
          if (layerBtn) {
            layerBtn.classList.remove('is-hidden-layer');
            layerBtn.setAttribute('aria-pressed', 'true');
          }
        }
        this.scene3d.selectStructure(s.id);
        this._handleSelectStructure(s.id, true);
      });
      this.dom.structureChips.appendChild(chip);
    }
  }

  _syncChipStates() {
    if (!this.scene3d) return;
    const state = this.scene3d.getState();
    const highlighted = new Set(state.highlightedIds);
    const hiddenLayers = new Set(state.hiddenLayers);

    this.dom.structureChips.querySelectorAll('.structure-chip').forEach((chip) => {
      const id = chip.dataset.structure;
      const layer = chip.dataset.layer;
      chip.classList.toggle('is-selected', state.selectedId === id);
      chip.classList.toggle('is-highlighted', highlighted.has(id));
      chip.style.opacity = hiddenLayers.has(layer) ? '0.35' : '1';
    });
  }

  _renderCalloutPins(pins = []) {
    if (!this.dom.hudLabelsLayer) return;
    this.dom.hudLabelsLayer.innerHTML = '';
    if (!pins || pins.length === 0) return;

    for (const pin of pins) {
      const s = this.structureMap.get(pin.id);
      if (!s) continue;
      const layer = this.layerMap.get(s.layer);
      const color = layer ? layer.color : '#f4ebd9';

      // Concise label for floating pin (strip parenthetical notes so 390px stays uncluttered)
      const shortName = (s.nameZh || '').replace(/（.*?）/g, '');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `callout-pin ${pin.isSelected ? 'is-selected' : ''}`;
      btn.dataset.calloutId = pin.id;
      btn.style.left = `${pin.x.toFixed(1)}px`;
      btn.style.top = `${pin.y.toFixed(1)}px`;
      btn.innerHTML = `
        <span class="callout-dot" style="color: ${this._escapeHtml(color)}; background: ${this._escapeHtml(color)};"></span>
        <span>${this._escapeHtml(shortName)}</span>
      `;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!this.scene3d) return;
        this.scene3d.selectStructure(pin.id);
        this._handleSelectStructure(pin.id, true);
      });
      this.dom.hudLabelsLayer.appendChild(btn);
    }
  }

  _handleSelectStructure(structureId, switchToDetail = false) {
    this._syncChipStates();
    if (!structureId) {
      this.dom.detailEmpty.classList.remove('is-hidden');
      this.dom.detailContent.classList.add('is-hidden');
      return;
    }

    const s = this.structureMap.get(structureId);
    if (!s) return;
    const layer = this.layerMap.get(s.layer);

    this.dom.detailEmpty.classList.add('is-hidden');
    this.dom.detailContent.classList.remove('is-hidden');

    if (layer) {
      this.dom.detailLayerBadge.textContent = `${layer.nameZh} (${layer.nameEn})`;
      this.dom.detailLayerBadge.style.color = layer.color;
      this.dom.detailLayerBadge.style.background = `${layer.color}22`;
    }
    this.dom.detailTitle.innerHTML = `${this._escapeHtml(s.nameZh)} <span class="detail-en">${this._escapeHtml(s.nameEn)}</span>`;
    const unit = this._getSliderUnit();
    const [minA, maxA] = s.relevantAngles || [0, Number(this.data?.meta?.sliderMax ?? 180)];
    this.dom.detailAngles.textContent = `${minA}${unit}–${maxA}${unit}`;
    this.dom.detailRole.textContent = s.roleZh || '';
    this.dom.detailComp.textContent = s.compensationZh || '';
    this.dom.detailPain.textContent = s.painSiteZh || '';
    this.dom.detailScript.textContent = s.clientScriptZh || '';

    if (switchToDetail) {
      this.setSheetTab('detail');
    }
  }

  _handleHoverStructure(structureId) {
    if (!structureId) {
      this.dom.hudHoverChip.classList.add('is-hidden');
      return;
    }
    const s = this.structureMap.get(structureId);
    if (!s) return;
    this.dom.hudHoverChip.textContent = `${s.nameZh} (${s.nameEn})`;
    this.dom.hudHoverChip.classList.remove('is-hidden');
  }

  setSheetTab(tabId) {
    if (!['wizard', 'layers', 'detail'].includes(tabId)) return;
    this.activeSheetTab = tabId;

    this.dom.sheetTabs.querySelectorAll('.sheet-tab').forEach((btn) => {
      const active = btn.dataset.sheetTab === tabId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    this.dom.tabWizard.classList.toggle('is-active', tabId === 'wizard');
    this.dom.tabLayers.classList.toggle('is-active', tabId === 'layers');
    this.dom.tabDetail.classList.toggle('is-active', tabId === 'detail');

    if (this.dom.sheetContent) {
      this.dom.sheetContent.scrollTop = 0;
    }
  }

  _clearCameraToolbarActive() {
    if (!this.dom.cameraToolbar) return;
    this.dom.cameraToolbar.querySelectorAll('.cam-pill').forEach((btn) => {
      btn.classList.remove('is-active');
      btn.setAttribute('aria-pressed', 'false');
    });
  }

  _bindControls() {
    // Movement switcher
    this.dom.movementSwitcher.querySelectorAll('.movement-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mv = btn.dataset.movement;
        if (mv) this.switchMovement(mv);
      });
    });

    // Sheet tabs
    this.dom.sheetTabs.querySelectorAll('.sheet-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.sheetTab;
        if (tab) this.setSheetTab(tab);
      });
    });

    if (this.dom.btnBackToLayers) {
      this.dom.btnBackToLayers.addEventListener('click', () => this.setSheetTab('layers'));
    }
    if (this.dom.btnBackToWizard) {
      this.dom.btnBackToWizard.addEventListener('click', () => this.setSheetTab('wizard'));
    }

    // Camera view presets
    this.dom.cameraToolbar.querySelectorAll('.cam-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!this.scene3d) return;
        const viewId = btn.dataset.camView;
        this.scene3d.setCameraView(viewId);
        this.dom.cameraToolbar.querySelectorAll('.cam-pill').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
      });
    });

    // HUD toggles: Silhouette, Callout Labels, Expand 3D
    this.dom.btnToggleSilhouette.addEventListener('click', () => {
      if (!this.scene3d) return;
      const next = !this.scene3d.getState().silhouetteVisible;
      this.scene3d.setSilhouetteVisible(next);
      this.dom.btnToggleSilhouette.classList.toggle('is-active', next);
      this.dom.btnToggleSilhouette.setAttribute('aria-pressed', next ? 'true' : 'false');
    });

    this.dom.btnToggleLabels.addEventListener('click', () => {
      if (!this.scene3d) return;
      const next = !this.scene3d.getState().labelsVisible;
      this.scene3d.setLabelsVisible(next);
      this.dom.btnToggleLabels.classList.toggle('is-active', next);
      this.dom.btnToggleLabels.setAttribute('aria-pressed', next ? 'true' : 'false');
    });

    this.dom.btnExpand3d.addEventListener('click', () => {
      const expanded = this.dom.appShell.classList.toggle('is-3d-expanded');
      this.dom.btnExpand3d.classList.toggle('is-active', expanded);
      this.dom.btnExpand3d.setAttribute('aria-pressed', expanded ? 'true' : 'false');
      this.dom.btnExpand3d.textContent = expanded ? '收起' : '展開';
      if (this.scene3d) {
        requestAnimationFrame(() => this.scene3d.resize());
        setTimeout(() => this.scene3d && this.scene3d.resize(), 220);
      }
    });

    // Slider & playback
    this.dom.angleSlider.addEventListener('input', (e) => {
      if (!this.scene3d) return;
      if (this.scene3d.getState().isPlaying) {
        this.scene3d.pause();
        this._updatePlayButton(false);
      }
      this.scene3d.setAngle(Number(e.target.value));
    });

    this.dom.btnPlay.addEventListener('click', () => {
      if (!this.scene3d) return;
      const isPlaying = this.scene3d.getState().isPlaying;
      if (isPlaying) {
        this.scene3d.pause();
        this._updatePlayButton(false);
      } else {
        this.scene3d.play();
        this._updatePlayButton(true);
      }
    });

    this.dom.btnSlowmo.addEventListener('click', () => {
      if (!this.scene3d) return;
      const next = !this.scene3d.getState().isSlowMo;
      this.scene3d.setSlowMo(next);
      this.dom.btnSlowmo.classList.toggle('is-active', next);
      this.dom.btnSlowmo.setAttribute('aria-pressed', next ? 'true' : 'false');
    });

    this.dom.btnResetView.addEventListener('click', () => {
      if (this.scene3d) {
        this.scene3d.resetView();
        this._clearCameraToolbarActive();
      }
    });

    this.dom.btnClearFocus.addEventListener('click', () => {
      if (!this.scene3d) return;
      this.scene3d.highlightStructures([]);
      this.scene3d.selectStructure(null);
      this._handleSelectStructure(null, false);
    });

    this.dom.btnResetAll.addEventListener('click', () => {
      this._resetAssessment();
    });

    this.dom.btnPrevStep.addEventListener('click', () => {
      if (this.isReportMode) {
        this.isReportMode = false;
        this.currentStepIndex = this.data.wizardSteps.length - 1;
      } else if (this.currentStepIndex > 0) {
        this.currentStepIndex -= 1;
      }
      this._onEnterCurrentStep();
    });

    this.dom.btnNextStep.addEventListener('click', () => {
      if (this.currentStepIndex === 0 && this.selectedRedFlags.size > 0) {
        return;
      }
      if (this.currentStepIndex < this.data.wizardSteps.length - 1) {
        this.currentStepIndex += 1;
        this._onEnterCurrentStep();
      } else {
        this.isReportMode = true;
        this._onEnterReport();
      }
    });
  }

  _updatePlayButton(isPlaying) {
    this.dom.playIcon.textContent = isPlaying ? '⏸' : '▶';
    this.dom.playLabel.textContent = isPlaying ? '暫停示範' : '自動示範';
  }

  _resetAssessment() {
    this.selectedRedFlags.clear();
    this.selections.clear();
    this.currentStepIndex = 0;
    this.isReportMode = false;
    if (this.scene3d) {
      this.scene3d.pause();
      this._updatePlayButton(false);
      this.scene3d.selectStructure(null);
      this._handleSelectStructure(null, false);
    }
    this.applyPreset(this._getDefaultPresetId());
    this._renderWizardProgress();
    this._renderWizardBody();
    this.setSheetTab('wizard');
    this.showToast('已重置所有評估項目');
  }

  // ---- WIZARD ENGINE ----

  _deriveStepShortLabel(step) {
    if (step.shortLabelZh) return step.shortLabelZh;
    if (step.stepNumber === 0) return '0 紅旗';
    const raw = (step.titleZh || '').split('｜')[1] || step.titleZh || '';
    const cleaned = raw.trim();
    if (cleaned.startsWith('AC')) return `${step.stepNumber} AC`;
    // Extract first 2 meaningful Chinese characters
    const cjk = cleaned.match(/[\u4e00-\u9fff]{2}/);
    return `${step.stepNumber} ${cjk ? cjk[0] : cleaned.slice(0, 2)}`;
  }

  _renderWizardProgress() {
    const steps = this.data.wizardSteps || [];
    const totalTabs = steps.length + 1;
    const redFlagActive = this.selectedRedFlags.size > 0;

    this.dom.wizardProgress.innerHTML = '';
    for (let i = 0; i < totalTabs; i++) {
      const isReportTab = i === steps.length;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'step-tab';

      const isActive = isReportTab ? this.isReportMode : (!this.isReportMode && this.currentStepIndex === i);
      if (isActive) btn.classList.add('is-active');
      if (i === 0 && redFlagActive) btn.classList.add('is-redflag');
      if (!isReportTab && !isActive && i < this.currentStepIndex && !redFlagActive) {
        btn.classList.add('is-completed');
      }

      if (redFlagActive && i > 0) {
        btn.disabled = true;
      }

      const labelText = isReportTab ? '報告' : this._deriveStepShortLabel(steps[i]);
      btn.innerHTML = `<span>${this._escapeHtml(labelText)}</span>`;
      btn.addEventListener('click', () => {
        if (redFlagActive && i > 0) return;
        if (isReportTab) {
          this.isReportMode = true;
          this._onEnterReport();
        } else {
          this.isReportMode = false;
          this.currentStepIndex = i;
          this._onEnterCurrentStep();
        }
      });
      this.dom.wizardProgress.appendChild(btn);
    }
  }

  _onEnterCurrentStep() {
    this._renderWizardProgress();
    this._renderWizardBody();
    const step = this.data.wizardSteps[this.currentStepIndex];
    if (!step || !this.scene3d) return;
    this._syncStepTo3D(step);
  }

  _syncStepTo3D(step) {
    if (!step || !this.scene3d) return;

    if (step.bindsTo === 'redFlags') {
      const rfCandidates = ['subacromial_space', 'anterior_capsule', 'biceps_long_head', 'gh_joint'];
      const rfHighlights = rfCandidates.filter((id) => this.structureMap.has(id)).slice(0, 2);
      this.scene3d.highlightStructures(rfHighlights);
      this._syncChipStates();
      return;
    }

    const selectedOptions = [];
    const byGroup = new Map();
    let hasClearSelected = false;

    for (const group of step.groups || []) {
      const chosen = this.selections.get(group.id);
      if (!chosen || chosen.size === 0) continue;
      const list = [];
      for (const opt of group.options || []) {
        if (chosen.has(opt.id)) {
          selectedOptions.push(opt);
          list.push(opt);
          if (opt.isClear) hasClearSelected = true;
        }
      }
      if (list.length > 0) byGroup.set(group.id, list);
    }

    const defaultPresetId = this._getDefaultPresetId();
    const baselinePresetId = this._getBaselinePresetId();

    if (step.id === 'step_1') {
      // Handle optional branch override group (e.g., prior_release_branch) cleanly alongside angle/path groups
      const priorOpt = (byGroup.get('prior_release_branch') || [])[0];
      let appliedPreset = null;
      let overrideAngle = null;

      if (priorOpt && priorOpt.syncPreset) {
        appliedPreset = priorOpt.syncPreset;
        this.applyPreset(appliedPreset);
        if (priorOpt.syncAngle !== undefined) overrideAngle = priorOpt.syncAngle;
      } else {
        // Check other groups in order for syncPreset / syncAngle
        for (const group of step.groups || []) {
          if (group.id === 'prior_release_branch') continue;
          const opts = byGroup.get(group.id) || [];
          for (const opt of opts) {
            if (opt.syncPreset) {
              appliedPreset = opt.syncPreset;
              this.applyPreset(appliedPreset);
              overrideAngle = opt.syncAngle ?? null;
            } else if (opt.syncAngle !== undefined) {
              if (!appliedPreset && group.id === 'angle_zone') {
                // e.g. zone_0_60 clears lingering fault drift/kyphosis to baseline before setting angle
                appliedPreset = baselinePresetId;
                this.applyPreset(baselinePresetId);
              }
              overrideAngle = opt.syncAngle;
            }
          }
        }

        if (!appliedPreset) {
          this.applyPreset(defaultPresetId);
          if (overrideAngle === null && step.syncAngle !== undefined) {
            overrideAngle = step.syncAngle;
          }
        }
      }

      if (overrideAngle !== null && overrideAngle !== undefined) {
        this.scene3d.setAngle(overrideAngle);
      }
    } else {
      let targetPreset = null;
      let targetAngle = step.syncAngle;
      for (const opt of selectedOptions) {
        if (opt.syncPreset) targetPreset = opt.syncPreset;
        if (opt.syncAngle !== undefined) targetAngle = opt.syncAngle;
      }
      if (targetPreset) {
        this.applyPreset(targetPreset);
        if (targetAngle !== undefined) this.scene3d.setAngle(targetAngle);
      } else if (targetAngle !== undefined) {
        this.scene3d.setAngle(targetAngle);
      }
    }

    // Deterministic highlight union across selected options in this step
    const highlights = new Set();
    for (const opt of selectedOptions) {
      for (const h of opt.highlightStructures || []) {
        highlights.add(h);
      }
    }

    if (highlights.size > 0) {
      // Preserve fault preset highlights if a fault-branch option with syncPreset is active alongside other selections
      if (step.id === 'step_1') {
        const priorOpt = (byGroup.get('prior_release_branch') || [])[0];
        if (priorOpt && priorOpt.syncPreset) {
          const p = this.presetMap.get(priorOpt.syncPreset);
          for (const h of p?.highlightStructures || []) highlights.add(h);
        }
      }
      this.scene3d.highlightStructures([...highlights]);
    } else if (hasClearSelected) {
      this.scene3d.highlightStructures(this._getBaselineHighlights());
    } else if (step.id !== 'step_1') {
      const previewIds = new Set();
      for (const group of step.groups || []) {
        for (const opt of group.options || []) {
          for (const h of opt.highlightStructures || []) previewIds.add(h);
        }
      }
      this.scene3d.highlightStructures([...previewIds]);
    }

    this._syncChipStates();
  }

  _renderWizardBody() {
    if (this.isReportMode) {
      this._renderReportView();
      return;
    }

    const steps = this.data.wizardSteps || [];
    const step = steps[this.currentStepIndex];
    if (!step) return;

    if (step.bindsTo === 'redFlags') {
      this._renderRedFlagStep(step);
      return;
    }

    this.dom.wizardFooter.classList.remove('is-hidden');
    this.dom.btnPrevStep.disabled = this.currentStepIndex === 0;
    this.dom.btnNextStep.disabled = false;
    this.dom.btnNextStep.textContent =
      this.currentStepIndex === steps.length - 1 ? '產生根源評估報告 →' : '下一步 →';
    this.dom.wizardFooterStatus.textContent = `Step ${step.stepNumber} / ${steps.length - 1}`;

    const container = document.createElement('div');
    container.className = 'wizard-body';
    container.innerHTML = `
      <div class="step-header">
        <span class="step-kicker">STEP ${step.stepNumber} OF ${steps.length - 1}</span>
        <h2 class="step-title">${this._escapeHtml(step.titleZh)}</h2>
        <p class="step-subtitle">${this._escapeHtml(step.subtitleZh || '')}</p>
      </div>
      ${step.coachingCueZh ? `<div class="coaching-cue">💡 教練提示：${this._escapeHtml(step.coachingCueZh)}</div>` : ''}
    `;

    for (const group of step.groups || []) {
      const groupEl = document.createElement('div');
      groupEl.className = 'option-group';
      const isSingle = group.selectionMode === 'single';
      groupEl.innerHTML = `
        <div class="group-title">
          <span>${this._escapeHtml(group.titleZh)}</span>
          <span class="group-mode-tag">${isSingle ? '單選' : '可複選'}</span>
        </div>
      `;

      const listEl = document.createElement('div');
      listEl.className = 'option-list';
      const selectedSet = this.selections.get(group.id) || new Set();

      for (const opt of group.options || []) {
        const isSelected = selectedSet.has(opt.id);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = [
          'option-card',
          isSingle ? 'is-single' : 'is-multi',
          opt.isClear ? 'is-clear-option' : '',
          isSelected ? 'is-selected' : '',
        ]
          .filter(Boolean)
          .join(' ');
        btn.dataset.optionId = opt.id;
        btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');

        btn.innerHTML = `
          <span class="option-check" aria-hidden="true">${isSelected ? '✓' : ''}</span>
          <span class="option-text">
            <span class="option-label">${this._escapeHtml(opt.labelZh)}</span>
            ${opt.detailZh ? `<span class="option-detail">${this._escapeHtml(opt.detailZh)}</span>` : ''}
          </span>
        `;

        btn.addEventListener('click', () => {
          this._toggleWizardOption(step, group, opt);
        });
        listEl.appendChild(btn);
      }

      groupEl.appendChild(listEl);
      container.appendChild(groupEl);
    }

    this.dom.wizardBody.innerHTML = '';
    this.dom.wizardBody.appendChild(container);
  }

  _renderRedFlagStep(step) {
    const rf = this.data.redFlags || {};
    const hasFlags = this.selectedRedFlags.size > 0;

    this.dom.btnPrevStep.disabled = true;
    this.dom.btnNextStep.disabled = hasFlags;
    this.dom.btnNextStep.textContent = hasFlags ? '已觸發紅旗（請先轉介）' : '無紅旗，開始評估 →';
    this.dom.wizardFooterStatus.textContent = hasFlags ? '⚠️ 安全閘口已觸發' : 'Step 0｜安全篩查';

    const wrapper = document.createElement('div');
    wrapper.className = 'wizard-body';
    wrapper.innerHTML = `
      <div class="step-header">
        <span class="step-kicker">STEP 0 · SAFETY GATE</span>
        <h2 class="step-title">${this._escapeHtml(rf.headlineZh || step.titleZh)}</h2>
        <p class="step-subtitle">${this._escapeHtml(rf.instructionZh || step.subtitleZh || '')}</p>
      </div>
    `;

    const listEl = document.createElement('div');
    listEl.className = 'option-list';
    for (const item of rf.items || []) {
      const active = this.selectedRedFlags.has(item.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `option-card is-danger-option ${active ? 'is-selected' : ''}`;
      btn.dataset.redflagId = item.id;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.innerHTML = `
        <span class="option-check" aria-hidden="true">${active ? '!' : ''}</span>
        <span class="option-text">
          <span class="option-label">${this._escapeHtml(item.labelZh)}</span>
          <span class="option-detail">${this._escapeHtml(item.detailZh || '')}</span>
        </span>
      `;
      btn.addEventListener('click', () => {
        if (this.selectedRedFlags.has(item.id)) {
          this.selectedRedFlags.delete(item.id);
        } else {
          this.selectedRedFlags.add(item.id);
        }
        this._renderWizardProgress();
        this._renderWizardBody();
      });
      listEl.appendChild(btn);
    }
    wrapper.appendChild(listEl);

    if (hasFlags && rf.referralGuidance) {
      const g = rf.referralGuidance;
      const refCard = document.createElement('div');
      refCard.className = 'referral-card';
      refCard.id = 'referral-screen';
      refCard.innerHTML = `
        <span class="referral-badge">🛑 立即停止評估與負重訓練</span>
        <h3>${this._escapeHtml(g.titleZh)}</h3>
        <p>${this._escapeHtml(g.summaryZh)}</p>
        <ul class="referral-list">
          ${(g.actionsZh || []).map((a) => `<li>${this._escapeHtml(a)}</li>`).join('')}
        </ul>
        <div class="client-script-box">
          <span class="script-tag">💬 講俾學員聽（轉介話術）</span>
          <p>${this._escapeHtml(g.clientScriptZh)}</p>
        </div>
        <div class="referral-actions">
          <button type="button" class="btn btn-danger" id="btn-copy-referral">📋 複製轉介紀錄 (WhatsApp)</button>
          <button type="button" class="btn btn-ghost" id="btn-clear-redflags">↺ 清除紅旗重設</button>
        </div>
      `;
      wrapper.appendChild(refCard);

      const copyBtn = refCard.querySelector('#btn-copy-referral');
      const clearBtn = refCard.querySelector('#btn-clear-redflags');
      if (copyBtn) {
        copyBtn.addEventListener('click', () => {
          this._copyTextToClipboard(this._buildRedFlagSummaryText(), '已複製安全紅旗轉介紀錄！');
        });
      }
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          this.selectedRedFlags.clear();
          this._renderWizardProgress();
          this._renderWizardBody();
        });
      }
    }

    this.dom.wizardBody.innerHTML = '';
    this.dom.wizardBody.appendChild(wrapper);
  }

  _toggleWizardOption(step, group, opt) {
    let set = this.selections.get(group.id);
    if (!set) {
      set = new Set();
      this.selections.set(group.id, set);
    }

    if (group.selectionMode === 'single') {
      if (set.has(opt.id) && !group.required) {
        set.delete(opt.id);
      } else {
        set.clear();
        set.add(opt.id);
      }
    } else {
      if (opt.isClear) {
        if (set.has(opt.id)) {
          set.delete(opt.id);
        } else {
          set.clear();
          set.add(opt.id);
        }
      } else {
        for (const o of group.options || []) {
          if (o.isClear) set.delete(o.id);
        }
        if (set.has(opt.id)) {
          set.delete(opt.id);
        } else {
          set.add(opt.id);
        }
      }
    }

    this._syncStepTo3D(step);
    this._renderWizardBody();
  }

  // ---- SCORING & REPORT ENGINE ----

  _getAllSelectedOptionIds() {
    const ids = new Set();
    for (const set of this.selections.values()) {
      for (const id of set) ids.add(id);
    }
    return ids;
  }

  evaluateAssessment() {
    const selectedIds = this._getAllSelectedOptionIds();
    const scoreMap = new Map();
    for (const rc of this.data.rootCauses || []) {
      scoreMap.set(rc.id, 0);
    }

    for (const rule of this.data.scoringRules || []) {
      if (selectedIds.has(rule.whenOption)) {
        for (const [causeId, pts] of Object.entries(rule.adds || {})) {
          const prev = scoreMap.get(causeId) || 0;
          scoreMap.set(causeId, prev + Number(pts || 0));
        }
      }
    }

    const ranked = [];
    for (const rc of this.data.rootCauses || []) {
      const clamped = Math.max(0, scoreMap.get(rc.id) || 0);
      if (clamped >= 3) {
        ranked.push({
          ...rc,
          score: clamped,
        });
      }
    }

    ranked.sort((a, b) => b.score - a.score);
    const top4 = ranked.slice(0, 4).map((item, idx) => {
      const isHigh = item.score >= 6 || (idx < 2 && item.score >= 4);
      return {
        ...item,
        probability: isHigh ? 'high' : 'medium',
        probabilityLabelZh: isHigh ? '高機會率' : '中機會率',
      };
    });

    // Data-driven fault preset detection (works across both movements)
    const faultPresetId = this._getFaultPresetId();
    let isFaultPreset = false;
    for (const step of this.data.wizardSteps || []) {
      for (const group of step.groups || []) {
        for (const opt of group.options || []) {
          if (selectedIds.has(opt.id) && opt.syncPreset === faultPresetId) {
            isFaultPreset = true;
          }
        }
      }
    }

    return {
      selectedIds,
      rankedCauses: top4,
      isFaultPreset,
      isBaseline: top4.length === 0,
    };
  }

  _buildMergedPlan(rankedCauses) {
    const topForPlan = rankedCauses.slice(0, 2);
    if (topForPlan.length === 0) {
      if (this.currentMovementId === 'bench_press') {
        return {
          release: [
            {
              causeTitle: '日常維持保養',
              titleZh: '前胸與後側肩袖輕度舒緩（維持推舉餘裕）',
              targetZh: 'Pectoralis Minor / Posterior Cuff',
              dosageZh: '30 秒 × 2 組',
              cueZh: '維持仰臥雙肩平貼凳面即可，唔需要過度用力拉扯。',
            },
          ],
          activate: [
            {
              causeTitle: '日常維持保養',
              titleZh: '彈力帶面拉＋「拗斷支槓」沉肩預熱',
              targetZh: 'Mid/Lower Trapezius / Rhomboids / Subscapularis',
              dosageZh: '12 次 × 2 組',
              cueZh: '起槓前先做好肩胛後縮沉低頂實凳面，手肘維持 45°–60° 平面。',
            },
          ],
          repattern: [
            {
              causeTitle: '日常維持保養',
              titleZh: '肩胛平面 45°–60° 穩定節奏臥推',
              targetZh: 'Tucked Scapular-Plane Bench Control',
              dosageZh: '8–10 次 × 2 組',
              cueZh: '落向胸骨下緣、手肘微收 45°–60°，全程維持背後底座穩固。',
            },
          ],
        };
      }
      return {
        release: [
          {
            causeTitle: '日常維持保養',
            titleZh: '胸椎與背闊肌輕度伸展（預防緊繃）',
            targetZh: 'Thoracic Spine / Latissimus Dorsi',
            dosageZh: '30 秒 × 2 組',
            cueZh: '動作輕鬆順暢，保持深呼吸，唔需要夾硬拉到痛。',
          },
        ],
        activate: [
          {
            causeTitle: '日常維持保養',
            titleZh: '牆壁滑手前鋸啟動（Wall Slide）',
            targetZh: 'Serratus Anterior / Lower Trapezius',
            dosageZh: '10 次 × 2 組',
            cueZh: '肋骨收實唔彈起，雙手輕輕推牆向上滑。',
          },
        ],
        repattern: [
          {
            causeTitle: '日常維持保養',
            titleZh: '肩胛平面過頭推舉（Scaption Plane）',
            targetZh: 'Overhead Scaption Control',
            dosageZh: '8–10 次 × 2 組',
            cueZh: '雙臂喺身體前約 30° 平面順暢上舉貼近耳旁，全程唔聳肩。',
          },
        ],
      };
    }

    const phases = { release: [], activate: [], repattern: [] };
    const seen = { release: new Set(), activate: new Set(), repattern: new Set() };

    for (const rc of topForPlan) {
      if (!rc.plan) continue;
      for (const phaseKey of ['release', 'activate', 'repattern']) {
        const p = rc.plan[phaseKey];
        if (!p || seen[phaseKey].has(p.titleZh)) continue;
        seen[phaseKey].add(p.titleZh);
        phases[phaseKey].push({
          causeTitle: rc.titleZh,
          ...p,
        });
      }
    }
    return phases;
  }

  _onEnterReport() {
    this._renderWizardProgress();
    const evaluation = this.evaluateAssessment();
    if (this.scene3d) {
      if (evaluation.isBaseline) {
        this.applyPreset(this._getBaselinePresetId());
        this.scene3d.highlightStructures(this._getBaselineHighlights());
      } else {
        const targetPreset = evaluation.isFaultPreset
          ? this._getFaultPresetId()
          : this._getDefaultPresetId();
        this.applyPreset(targetPreset);
        const topHighlights = new Set();
        for (const c of evaluation.rankedCauses.slice(0, 2)) {
          for (const h of c.highlightStructures || []) topHighlights.add(h);
        }
        if (topHighlights.size > 0) {
          this.scene3d.highlightStructures([...topHighlights]);
        }
      }
      this._syncChipStates();
    }
    this._renderReportView(evaluation);
  }

  _renderReportView(cachedEval = null) {
    const evaluation = cachedEval || this.evaluateAssessment();
    const { rankedCauses, isBaseline, isFaultPreset } = evaluation;
    const plan = this._buildMergedPlan(rankedCauses);

    this.dom.btnPrevStep.disabled = false;
    this.dom.btnNextStep.disabled = true;
    this.dom.btnNextStep.textContent = '已完成評估報告';
    this.dom.wizardFooterStatus.textContent = isBaseline ? '評估完成｜低風險對照' : '評估完成｜根源推論報告';

    const baselinePreset = this.presetMap.get(this._getBaselinePresetId());
    const faultPreset = this.presetMap.get(this._getFaultPresetId());
    const defaultPreset = this.presetMap.get(this._getDefaultPresetId());
    const activePreset = isBaseline
      ? baselinePreset
      : (isFaultPreset ? faultPreset : defaultPreset);

    const caseLabel = isBaseline
      ? (baselinePreset?.labelZh || '低風險／理想動作基準')
      : (activePreset?.labelZh || '根源推論評估');

    const wrapper = document.createElement('div');
    wrapper.className = 'wizard-body';

    wrapper.innerHTML = `
      <div class="step-header">
        <span class="step-kicker">ASSESSMENT REPORT · ${this._escapeHtml(caseLabel)}</span>
        <h2 class="step-title">教練即時根源推論與 3 步改善次序</h2>
        <p class="step-subtitle">點選任一嫌疑根源可即時在 3D 模型高亮對應結構並示範動作位置。</p>
      </div>
    `;

    const causesTitle = document.createElement('h3');
    causesTitle.className = 'report-section-title';
    causesTitle.textContent = isBaseline ? '✅ 動作基準結果' : `🎯 重點嫌疑根源排序（共 ${rankedCauses.length} 項）`;
    wrapper.appendChild(causesTitle);

    if (isBaseline) {
      const baseCard = document.createElement('div');
      baseCard.className = 'cause-card is-baseline';
      const baseBadge = baselinePreset?.badgeZh || '正常對照';
      baseCard.innerHTML = `
        <div class="cause-top">
          <div>
            <div class="cause-badges">
              <span class="prob-badge is-safe">低風險</span>
              <span class="case-fit-badge">${this._escapeHtml(baseBadge)}</span>
            </div>
            <h4 class="cause-title">低風險／無明顯高張力或節律失衡</h4>
          </div>
        </div>
        <p class="cause-reason">是次篩查未見明顯紅旗警號、被動受限或肩胛失衡分數（各項根源得分 &lt; 3）。建議維持肩胛穩定控制與常規熱身啟動即可。</p>
        <div class="client-script-box">
          <span class="script-tag">💬 講俾學員聽（白話版）</span>
          <p>「你今日測試活動度同肩胛配合都幾順暢，冇明顯緊繃拉扯或者夾痛警號，我哋照正常動作控制加少少熱身啟動就可以安全訓練！」</p>
        </div>
      `;
      wrapper.appendChild(baseCard);
    } else {
      for (const rc of rankedCauses) {
        const card = document.createElement('div');
        card.className = `cause-card is-${rc.probability}`;
        card.innerHTML = `
          <div class="cause-top">
            <div>
              <div class="cause-badges">
                <span class="prob-badge is-${rc.probability}">${this._escapeHtml(rc.probabilityLabelZh)} (${rc.score}分)</span>
                <span class="case-fit-badge">${this._escapeHtml(rc.caseFit || '')}</span>
              </div>
              <h4 class="cause-title">${this._escapeHtml(rc.titleZh)}</h4>
            </div>
            <button type="button" class="btn btn-sm btn-ghost btn-highlight-cause">喺 3D 高亮顯示</button>
          </div>
          <p class="cause-reason">${this._escapeHtml(rc.reasonZh)}</p>
          <div class="client-script-box">
            <span class="script-tag">💬 講俾學員聽（白話版）</span>
            <p>${this._escapeHtml(rc.clientScriptZh)}</p>
          </div>
        `;
        const hlBtn = card.querySelector('.btn-highlight-cause');
        hlBtn.addEventListener('click', () => {
          if (!this.scene3d) return;
          const fit = rc.caseFit || '';
          const targetPresetId = (fit.includes('1B') && !fit.includes('1A')) || isFaultPreset
            ? this._getFaultPresetId()
            : this._getDefaultPresetId();
          this.applyPreset(targetPresetId);
          this.scene3d.highlightStructures(rc.highlightStructures || []);
          this._syncChipStates();
          if (rc.highlightStructures && rc.highlightStructures.length > 0) {
            const firstId = rc.highlightStructures[0];
            this.scene3d.selectStructure(firstId);
            this._handleSelectStructure(firstId, false);
          }
          this.showToast(`已在 3D 高亮：${rc.titleZh}`);
        });
        wrapper.appendChild(card);
      }
    }

    const planTitle = document.createElement('h3');
    planTitle.className = 'report-section-title';
    planTitle.textContent = '🛠️ 三步改善課表（Release → Activate → Re-pattern）';
    wrapper.appendChild(planTitle);

    const planGrid = document.createElement('div');
    planGrid.className = 'plan-grid';

    const phaseMeta = [
      { key: 'release', cls: 'phase-release', label: '① Release 放鬆過緊限制組織' },
      { key: 'activate', cls: 'phase-activate', label: '② Activate 喚醒穩定與肩胛控制' },
      { key: 'repattern', cls: 'phase-repattern', label: '③ Re-pattern 動作力線修正' },
    ];

    for (const pm of phaseMeta) {
      const items = plan[pm.key] || [];
      if (items.length === 0) continue;
      const pCard = document.createElement('div');
      pCard.className = `plan-phase-card ${pm.cls}`;
      pCard.innerHTML = `
        <div class="plan-phase-header">
          <span class="plan-phase-tag">${this._escapeHtml(pm.label)}</span>
        </div>
        ${items
          .map(
            (item) => `
          <div class="plan-item">
            <div class="plan-item-title">${this._escapeHtml(item.titleZh)}</div>
            <div class="plan-item-meta">目標：${this._escapeHtml(item.targetZh)} · 建議劑量：${this._escapeHtml(item.dosageZh)}</div>
            <p class="plan-item-cue">${this._escapeHtml(item.cueZh)}</p>
            ${item.causeTitle ? `<span class="plan-item-cause">針對根源：${this._escapeHtml(item.causeTitle)}</span>` : ''}
          </div>
        `
          )
          .join('')}
      `;
      planGrid.appendChild(pCard);
    }
    wrapper.appendChild(planGrid);

    const ctaRow = document.createElement('div');
    ctaRow.className = 'report-cta-row';
    ctaRow.innerHTML = `
      <button type="button" class="btn btn-safe" id="btn-copy-whatsapp">📋 一鍵複製 WhatsApp 摘要</button>
      <button type="button" class="btn btn-ghost" id="btn-restart-wizard">↺ 重新評估另一位學員</button>
    `;
    wrapper.appendChild(ctaRow);

    this.dom.wizardBody.innerHTML = '';
    this.dom.wizardBody.appendChild(wrapper);

    const copyBtn = document.getElementById('btn-copy-whatsapp');
    const restartBtn = document.getElementById('btn-restart-wizard');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        const text = this._buildWhatsAppSummaryText(evaluation, plan);
        this._copyTextToClipboard(text, '已複製 WhatsApp 評估摘要！');
      });
    }
    if (restartBtn) {
      restartBtn.addEventListener('click', () => this._resetAssessment());
    }
  }

  _buildRedFlagSummaryText() {
    const tpl = this.data.whatsappTemplate || {};
    const header = tpl.redFlagHeaderZh || '【KineCoach 安全紅旗轉介紀錄】';
    const items = (this.data.redFlags?.items || []).filter((i) => this.selectedRedFlags.has(i.id));
    const lines = [
      header,
      `觸發項目：${items.map((i) => i.labelZh).join('、')}`,
      `處理建議：${this.data.redFlags?.referralGuidance?.summaryZh || '建議停止負重訓練並轉介物理治療師或醫生評估。'}`,
      `學員溝通重點：${this.data.redFlags?.referralGuidance?.clientScriptZh || ''}`,
      '',
      tpl.disclaimerZh || this.data.meta?.disclaimer || '',
    ];
    return lines.join('\n');
  }

  _buildWhatsAppSummaryText(evaluation, plan) {
    const tpl = this.data.whatsappTemplate || {};
    const labels = tpl.labels || {};
    const { selectedIds, rankedCauses, isBaseline, isFaultPreset } = evaluation;

    const selectedLabels = [];
    let primaryPhaseLabel = null;
    const step1 = (this.data.wizardSteps || [])[1];
    const primaryGroupIds = new Set((step1?.groups || []).slice(0, 2).map((g) => g.id));

    for (const step of this.data.wizardSteps || []) {
      for (const group of step.groups || []) {
        for (const opt of group.options || []) {
          if (selectedIds.has(opt.id)) {
            selectedLabels.push(opt.labelZh);
            if (!primaryPhaseLabel && primaryGroupIds.has(group.id) && (opt.syncAngle !== undefined || opt.syncPreset)) {
              primaryPhaseLabel = opt.labelZh;
            }
          }
        }
      }
    }

    const baselinePreset = this.presetMap.get(this._getBaselinePresetId());
    const faultPreset = this.presetMap.get(this._getFaultPresetId());
    const defaultPreset = this.presetMap.get(this._getDefaultPresetId());

    if (!primaryPhaseLabel) {
      if (isBaseline) {
        primaryPhaseLabel = '全幅測試軌跡暢順，未見明顯受限或夾擠壓力區';
      } else {
        const refPreset = isFaultPreset ? faultPreset : defaultPreset;
        const unit = this._getSliderUnit();
        const bands = this.data.meta?.sliderBands || [];
        const defVal = refPreset?.defaultAngle ?? 0;
        const band = bands.find((b) => defVal >= b.from && defVal <= b.to);
        primaryPhaseLabel = band?.labelZh || `${defVal}${unit}`;
      }
    }

    const caseType = isBaseline
      ? `低風險基準（${baselinePreset?.labelZh || '無明顯受限'}）`
      : (isFaultPreset ? faultPreset?.labelZh : defaultPreset?.labelZh) || '根源評估';

    const topCausesText = isBaseline
      ? '未見高張力或節律失衡（各項根源得分 < 3）'
      : rankedCauses
          .slice(0, 3)
          .map((c, idx) => `${idx + 1}. ${c.titleZh}［${c.probabilityLabelZh}］`)
          .join('\n');

    const clientCue = isBaseline
      ? '活動度同肩胛配合順暢，維持熱身啟動即可安全訓練。'
      : rankedCauses[0]?.clientScriptZh || '';

    const fmtPhase = (arr) =>
      (arr || []).map((x) => `• ${x.titleZh}（${x.dosageZh}）— ${x.cueZh}`).join('\n');

    const lines = [
      tpl.headerZh || '【KineCoach 肩部評估摘要】',
      `${labels.caseTypeZh || '評估類型'}：${caseType}`,
      `${labels.angleZh || '壓力角度／階段'}：${primaryPhaseLabel}`,
      `${labels.testSummaryZh || '關鍵測試發現'}：${selectedLabels.length > 0 ? selectedLabels.join('；') : '常規篩查完成'}`,
      '',
      `${labels.topCausesZh || '重點嫌疑根源'}：`,
      topCausesText,
      '',
      `${labels.clientCueZh || '學員白話重點'}：`,
      clientCue,
      '',
      `${labels.releaseZh || '① Release 放鬆'}：`,
      fmtPhase(plan.release),
      '',
      `${labels.activateZh || '② Activate 啟動'}：`,
      fmtPhase(plan.activate),
      '',
      `${labels.repatternZh || '③ Re-pattern 動作修正'}：`,
      fmtPhase(plan.repattern),
      '',
      tpl.disclaimerZh || this.data.meta?.disclaimer || '',
    ];

    return lines.join('\n');
  }

  async _copyTextToClipboard(text, successMessage) {
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch (_err) {
        copied = false;
      }
    }

    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (_err) {
        copied = false;
      }
    }

    this.showToast(copied ? successMessage : '未能自動寫入剪貼簿，請手動複製');
  }

  showToast(message) {
    if (!this.dom.toast) return;
    this.dom.toast.textContent = message;
    this.dom.toast.classList.add('is-visible');
    this.dom.toast.setAttribute('aria-hidden', 'false');
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this.dom.toast.classList.remove('is-visible');
      this.dom.toast.setAttribute('aria-hidden', 'true');
    }, 2800);
  }

  _escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}

function clampPct(v) {
  return Math.max(0, Math.min(100, Number(v) || 0));
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new KineCoachApp();
  app.init();
});
