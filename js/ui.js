/*
 * EBAS ui.js
 * DOM操作・イベント配線。計算そのものは calc.js / plans.js に委譲する。
 */
(function (global, document) {
  'use strict';

  var calc = global.EBAS.calc;
  var plansModule = global.EBAS.plans;

  var STORAGE_KEY = 'ebas_state_v1';
  // 保存データの人数の形式。2 = 途中参加の人数は元の区分の人数に含まれる（内数）
  var COUNTS_VERSION = 2;
  var MAX_COUNT = 999;
  var COUNT_CATEGORIES = ['drink', 'no_drink'];
  var GENDERS = ['male', 'female'];

  // 固定額を指定できる区分（グループ id）。calc.js のグループの並びに合わせる
  var FIXED_TARGET_IDS = [];
  COUNT_CATEGORIES.forEach(function (category) {
    GENDERS.forEach(function (gender) {
      FIXED_TARGET_IDS.push(category + '_' + gender);
      FIXED_TARGET_IDS.push(calc.buildPartialGroupId(category, gender));
    });
  });

  // 直近の「現在の設定」の結果（固定額の初期値に使う）
  var lastCurrentResult = null;

  var state = createInitialState();

  function createInitialState() {
    return {
      totalBill: 0,
      categoryGenderCounts: {
        drink: { male: 0, female: 0 },
        no_drink: { male: 0, female: 0 },
        partial: { male: 0, female: 0 },
        no_charge: 0,
      },
      partialParticipation: {
        drink: { male: false, female: false },
        no_drink: { male: false, female: false },
      },
      partialCounts: {
        drink: { male: 0, female: 0 },
        no_drink: { male: 0, female: 0 },
      },
      genderMode: calc.GENDER_MODE.DISCOUNT,
      modeConfigs: {
        discount: shallowCopy(calc.DEFAULT_DISCOUNT_CONFIG),
        fixed_weight: shallowCopy(calc.DEFAULT_FIXED_GENDER_WEIGHT),
        matrix: deepCopyMatrix(calc.DEFAULT_CATEGORY_GENDER_MATRIX),
      },
      roundingUnit: calc.DEFAULT_ROUNDING_UNIT,
      desiredRoundingUnit: calc.DEFAULT_ROUNDING_UNIT,
      customRoundingUnit: 500,
      roundingMethod: calc.DEFAULT_ROUNDING_METHOD,
      countsVersion: COUNTS_VERSION,
      // グループ id → { enabled, amount }
      fixedAmounts: {},
      remainderPolicy: calc.DEFAULT_REMAINDER_POLICY,
      // 幹事負担の上限（円）。null は上限なし
      organizerLimit: null,
    };
  }

  function shallowCopy(obj) {
    var copy = {};
    for (var key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        copy[key] = obj[key];
      }
    }
    return copy;
  }

  function deepCopyMatrix(matrixConfig) {
    var weights = {};
    for (var category in matrixConfig.weights) {
      if (Object.prototype.hasOwnProperty.call(matrixConfig.weights, category)) {
        weights[category] = shallowCopy(matrixConfig.weights[category]);
      }
    }
    return { weights: weights };
  }

  function normalizeCategoryGenderCounts(counts) {
    var normalized = {
      drink: {
        male: (counts.drink && counts.drink.male) || 0,
        female: (counts.drink && counts.drink.female) || 0,
      },
      no_drink: {
        male: (counts.no_drink && counts.no_drink.male) || 0,
        female: (counts.no_drink && counts.no_drink.female) || 0,
      },
      partial: {
        male: (counts.partial && counts.partial.male) || 0,
        female: (counts.partial && counts.partial.female) || 0,
      },
      no_charge: counts.no_charge || counts.absent || 0,
    };
    return normalized;
  }

  function normalizePartialParticipation(flags) {
    flags = flags || {};
    return {
      drink: {
        male: Boolean(flags.drink && flags.drink.male),
        female: Boolean(flags.drink && flags.drink.female),
      },
      no_drink: {
        male: Boolean(flags.no_drink && flags.no_drink.male),
        female: Boolean(flags.no_drink && flags.no_drink.female),
      },
    };
  }

  function normalizePartialCounts(counts) {
    counts = counts || {};
    return {
      drink: {
        male: (counts.drink && counts.drink.male) || 0,
        female: (counts.drink && counts.drink.female) || 0,
      },
      no_drink: {
        male: (counts.no_drink && counts.no_drink.male) || 0,
        female: (counts.no_drink && counts.no_drink.female) || 0,
      },
    };
  }

  function normalizeFixedAmounts(saved) {
    var normalized = {};
    if (!saved || typeof saved !== 'object') return normalized;
    FIXED_TARGET_IDS.forEach(function (id) {
      var entry = saved[id];
      if (!entry || typeof entry !== 'object') return;
      normalized[id] = {
        enabled: Boolean(entry.enabled),
        amount: typeof entry.amount === 'number' && entry.amount >= 0 ? Math.floor(entry.amount) : calc.DEFAULT_FIXED_AMOUNT,
      };
    });
    return normalized;
  }

  /**
   * 旧形式（性別単位の固定額 { enabled, gender, amount }）を区分ごとの固定額に変換する。
   */
  function migrateGenderFixedAmount(old) {
    var converted = {};
    if (!old || !old.enabled || (old.gender !== 'male' && old.gender !== 'female')) return converted;
    var amount = typeof old.amount === 'number' && old.amount >= 0 ? Math.floor(old.amount) : calc.DEFAULT_FIXED_AMOUNT;
    COUNT_CATEGORIES.forEach(function (category) {
      converted[category + '_' + old.gender] = { enabled: true, amount: amount };
      converted[calc.buildPartialGroupId(category, old.gender)] = { enabled: true, amount: amount };
    });
    return converted;
  }

  /**
   * 旧形式では途中参加の人数を元の区分の人数とは別に数えていたため、元の区分の人数に足して内数にする。
   */
  function migratePartialCountsToInclusive() {
    COUNT_CATEGORIES.forEach(function (category) {
      GENDERS.forEach(function (gender) {
        if (!state.partialParticipation[category][gender]) return;
        state.categoryGenderCounts[category][gender] += state.partialCounts[category][gender];
      });
    });
  }

  function clampPartialCounts() {
    COUNT_CATEGORIES.forEach(function (category) {
      GENDERS.forEach(function (gender) {
        var total = state.categoryGenderCounts[category][gender];
        state.partialCounts[category][gender] = Math.min(state.partialCounts[category][gender], total);
      });
    });
  }

  // ---- localStorage 永続化 ----

  function persistState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      // localStorage が使えない環境でもアプリは動作を継続する
    }
  }

  function loadPersistedState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== 'object') return;
      if (typeof saved.totalBill === 'number') state.totalBill = saved.totalBill;
      if (saved.categoryGenderCounts) state.categoryGenderCounts = normalizeCategoryGenderCounts(saved.categoryGenderCounts);
      if (saved.partialParticipation) state.partialParticipation = normalizePartialParticipation(saved.partialParticipation);
      if (saved.partialCounts) state.partialCounts = normalizePartialCounts(saved.partialCounts);
      if (saved.genderMode) state.genderMode = saved.genderMode;
      if (saved.modeConfigs) state.modeConfigs = saved.modeConfigs;
      if (saved.roundingUnit) state.roundingUnit = saved.roundingUnit;
      if (saved.desiredRoundingUnit) {
        state.desiredRoundingUnit = saved.desiredRoundingUnit;
      } else if (typeof saved.roundingUnit === 'number') {
        // 旧バージョンの保存データには desiredRoundingUnit が無いため、
        // 既存の roundingUnit をユーザーの希望値として引き継ぐ
        state.desiredRoundingUnit = saved.roundingUnit;
      }
      if (saved.customRoundingUnit) state.customRoundingUnit = saved.customRoundingUnit;
      if (saved.roundingMethod) state.roundingMethod = saved.roundingMethod;
      if (saved.countsVersion !== COUNTS_VERSION && saved.partialCounts) migratePartialCountsToInclusive();
      clampPartialCounts();
      if (saved.fixedAmounts) {
        state.fixedAmounts = normalizeFixedAmounts(saved.fixedAmounts);
      } else if (saved.fixedAmount) {
        state.fixedAmounts = migrateGenderFixedAmount(saved.fixedAmount);
      }
      var policies = Object.keys(calc.REMAINDER_POLICY).map(function (key) { return calc.REMAINDER_POLICY[key]; });
      if (policies.indexOf(saved.remainderPolicy) !== -1) {
        state.remainderPolicy = saved.remainderPolicy;
      }
      if (typeof saved.organizerLimit === 'number' && saved.organizerLimit >= 0) state.organizerLimit = saved.organizerLimit;
    } catch (e) {
      // 保存データが壊れている場合はデフォルト状態のまま続行する
    }
  }


  function formatNumberWithCommas(value) {
    var amount = Math.max(0, Math.floor(Number(value) || 0));
    return amount.toLocaleString('ja-JP');
  }

  /**
   * 全角数字（０〜９）を半角に直し、数字以外を取り除いた文字列を返す。
   * 日本語入力（IME）が全角のままでも数字を入力できるようにするため。
   */
  function extractDigits(value) {
    return String(value || '')
      .replace(/[０-９]/g, function (ch) {
        return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
      })
      .replace(/[^0-9]/g, '');
  }

  function parseCommaNumber(value) {
    return Number(extractDigits(value)) || 0;
  }

  /**
   * 数値入力欄の input イベントを登録する。IME で変換中（isComposing）は値を書き換えず、
   * 変換が確定したとき（compositionend）に処理する。
   */
  function onNumericInput(el, handler) {
    el.addEventListener('input', function (e) {
      if (e.isComposing) return;
      handler(e);
    });
    el.addEventListener('compositionend', handler);
  }

  // ---- フォームへの初期値反映（保存状態の復元用） ----

  function syncFormFromState() {
    document.getElementById('input-total-bill').value = formatNumberWithCommas(state.totalBill);

    document.querySelectorAll('.count-row').forEach(function (row) {
      var category = row.dataset.category;
      var gender = row.dataset.gender;
      var display = row.querySelector('[data-role="count-display"]');
      var isPartialRow = row.dataset.partial === 'true';
      var value = isPartialRow ? state.partialCounts[category][gender] : (gender ? state.categoryGenderCounts[category][gender] : state.categoryGenderCounts[category]);
      var partialToggle = row.querySelector('[data-role="partial-toggle"]');
      display.value = value;
      if (partialToggle) partialToggle.checked = Boolean(state.partialParticipation[category][gender]);
      if (isPartialRow) row.hidden = !state.partialParticipation[category][gender];
    });

    document.querySelector('input[name="gender-mode"][value="' + state.genderMode + '"]').checked = true;
    ['discount', 'fixed_weight', 'matrix'].forEach(function (mode) {
      document.getElementById('mode-config-' + mode).hidden = mode !== state.genderMode;
    });

    document.getElementById('discount-gender').value = state.modeConfigs.discount.discountedGender;
    var discountPercent = Math.round(state.modeConfigs.discount.discountRate * 100);
    document.getElementById('discount-rate').value = discountPercent;
    document.getElementById('discount-rate-slider').value = discountPercent;
    document.getElementById('fixed-weight-male').value = state.modeConfigs.fixed_weight.maleWeight;
    document.getElementById('fixed-weight-male-slider').value = state.modeConfigs.fixed_weight.maleWeight;
    document.getElementById('fixed-weight-female').value = state.modeConfigs.fixed_weight.femaleWeight;
    document.getElementById('fixed-weight-female-slider').value = state.modeConfigs.fixed_weight.femaleWeight;
    document.querySelectorAll('.matrix-weight').forEach(function (input) {
      var category = input.dataset.category;
      var gender = input.dataset.gender;
      input.value = state.modeConfigs.matrix.weights[category][gender];
    });

    syncFixedAmountRowsFromState();

    updateRoundingUnitOptions();
    syncRoundingUnitControls();
    document.getElementById('select-rounding-method').value = state.roundingMethod;
    document.getElementById('select-remainder-policy').value = state.remainderPolicy;
    document.getElementById('input-organizer-limit').value =
      state.organizerLimit === null ? '' : formatNumberWithCommas(state.organizerLimit);
    syncRemainderPolicyControls();
  }

  function syncRemainderPolicyControls() {
    var isOrganizer = state.remainderPolicy === calc.REMAINDER_POLICY.ORGANIZER;
    var isSurplus = state.remainderPolicy === calc.REMAINDER_POLICY.SURPLUS;
    document.getElementById('organizer-config').hidden = !isOrganizer;
    document.getElementById('surplus-hint').hidden = !isSurplus;
    document.getElementById('select-rounding-method').disabled = isOrganizer || isSurplus;
    var methodHint = document.getElementById('rounding-method-hint');
    methodHint.hidden = !(isOrganizer || isSurplus);
    methodHint.textContent = isOrganizer
      ? '「幹事が負担」では、1人あたりを常に切り捨てます。'
      : '「余剰を出す」では、1人あたりを常に切り上げます。';
  }

  // ---- 固定額指定（区分ごと） ----

  function getFixedEntry(id) {
    return state.fixedAmounts[id] || { enabled: false, amount: calc.DEFAULT_FIXED_AMOUNT };
  }

  function buildFixedAmountRows() {
    var list = document.getElementById('fixed-amount-list');
    FIXED_TARGET_IDS.forEach(function (id) {
      var row = document.createElement('div');
      row.className = 'fixed-row';
      row.dataset.groupId = id;
      row.hidden = true;
      row.innerHTML =
        '<label class="check-row"><input type="checkbox" data-role="fixed-enabled"> <span data-role="fixed-label"></span></label>' +
        '<span class="fixed-row__amount"><input type="text" data-role="fixed-amount" inputmode="numeric" pattern="[0-9,]*" autocomplete="off"> 円</span>';
      list.appendChild(row);

      var checkbox = row.querySelector('[data-role="fixed-enabled"]');
      var amountInput = row.querySelector('[data-role="fixed-amount"]');
      checkbox.addEventListener('change', function () {
        var entry = state.fixedAmounts[id];
        if (!entry) {
          // 初めて固定するときは、今の1人あたり金額を初期値にする
          entry = { enabled: false, amount: getCurrentPerPersonAmount(id) || calc.DEFAULT_FIXED_AMOUNT };
          state.fixedAmounts[id] = entry;
        }
        entry.enabled = checkbox.checked;
        amountInput.value = formatNumberWithCommas(entry.amount);
        amountInput.disabled = !checkbox.checked;
        render();
      });
      onNumericInput(amountInput, function () {
        var entry = state.fixedAmounts[id];
        if (!entry) return;
        entry.amount = parseCommaNumber(amountInput.value);
        amountInput.value = formatNumberWithCommas(entry.amount);
        render();
      });
      amountInput.addEventListener('focus', function () {
        amountInput.select();
      });
    });
  }

  function getCurrentPerPersonAmount(id) {
    if (!lastCurrentResult || !lastCurrentResult.ok) return 0;
    var group = lastCurrentResult.groups.filter(function (g) { return g.id === id; })[0];
    if (!group || !group.perPersonAmounts.length) return 0;
    return group.perPersonAmounts[0].amount;
  }

  function syncFixedAmountRowsFromState() {
    document.querySelectorAll('.fixed-row').forEach(function (row) {
      var entry = getFixedEntry(row.dataset.groupId);
      var checkbox = row.querySelector('[data-role="fixed-enabled"]');
      var amountInput = row.querySelector('[data-role="fixed-amount"]');
      checkbox.checked = entry.enabled;
      amountInput.value = formatNumberWithCommas(entry.amount);
      amountInput.disabled = !entry.enabled;
    });
  }

  /**
   * 人数が1人以上の区分だけ固定額の行を表示し、区分名と人数を最新にする。
   */
  function updateFixedAmountRows(groups) {
    var byId = {};
    groups.forEach(function (g) { byId[g.id] = g; });
    var visibleCount = 0;
    document.querySelectorAll('.fixed-row').forEach(function (row) {
      var group = byId[row.dataset.groupId];
      var visible = Boolean(group && group.count > 0);
      row.hidden = !visible;
      if (!visible) return;
      visibleCount += 1;
      row.querySelector('[data-role="fixed-label"]').textContent = group.label + '（' + group.count + '人）';
      row.querySelector('[data-role="fixed-amount"]').setAttribute('aria-label', group.label + 'の1人あたり固定額（円）');
    });
    document.getElementById('fixed-amount-empty').hidden = visibleCount > 0;
  }

  function buildFixedAmountMap(groups) {
    var map = {};
    groups.forEach(function (g) {
      var entry = state.fixedAmounts[g.id];
      if (entry && entry.enabled && g.count > 0) map[g.id] = entry.amount;
    });
    return map;
  }

  /**
   * スライダーと数値入力欄を相互に同期させる。どちらを操作しても onValue に数値が渡る。
   */
  function wireSliderPair(sliderId, numberId, onValue) {
    var slider = document.getElementById(sliderId);
    var numberInput = document.getElementById(numberId);
    slider.addEventListener('input', function () {
      numberInput.value = slider.value;
      onValue(Number(slider.value) || 0);
    });
    numberInput.addEventListener('input', function () {
      // 範囲外の値はスライダー側では端に寄るだけで、数値入力欄の値をそのまま使う
      slider.value = numberInput.value;
      onValue(Number(numberInput.value) || 0);
    });
  }

  // ---- イベントハンドラ ----

  function getCount(category, gender, isPartialRow) {
    if (isPartialRow) return state.partialCounts[category][gender];
    return gender ? state.categoryGenderCounts[category][gender] : state.categoryGenderCounts[category];
  }

  function getPartialRowInput(category, gender) {
    var row = document.querySelector('.count-row--partial[data-category="' + category + '"][data-gender="' + gender + '"]');
    return row ? row.querySelector('[data-role="count-display"]') : null;
  }

  /**
   * 人数を設定する。途中参加は元の区分の内数なので、元の区分の人数を超えないようにする。
   * deferPartialClamp が true のときは、元の区分の人数を減らしても途中参加の人数をすぐには減らさない
   * （数字の入力途中に一時的に小さい値になっても、途中参加の人数が失われないようにするため。
   *   計算では buildCalculationCounts が元の区分の人数で抑える。確定は入力欄から離れたとき）。
   * @returns {number} 実際に設定した人数
   */
  function setCount(category, gender, isPartialRow, value, deferPartialClamp) {
    var newValue = Math.min(MAX_COUNT, Math.max(0, Math.floor(Number(value) || 0)));
    if (isPartialRow) {
      newValue = Math.min(newValue, state.categoryGenderCounts[category][gender]);
      state.partialCounts[category][gender] = newValue;
    } else if (gender) {
      state.categoryGenderCounts[category][gender] = newValue;
      if (!deferPartialClamp) commitPartialClamp(category, gender);
    } else {
      state.categoryGenderCounts[category] = newValue;
    }
    return newValue;
  }

  /**
   * 途中参加の人数を元の区分の人数以下に確定させ、表示も合わせる。
   */
  function commitPartialClamp(category, gender) {
    if (!state.partialCounts[category]) return;
    var total = state.categoryGenderCounts[category][gender];
    if (state.partialCounts[category][gender] > total) {
      state.partialCounts[category][gender] = total;
      var partialInput = getPartialRowInput(category, gender);
      if (partialInput) partialInput.value = total;
    }
  }

  function handleCountChange(category, gender, delta, displayEl, isPartialRow) {
    displayEl.value = setCount(category, gender, isPartialRow, getCount(category, gender, isPartialRow) + delta);
    render();
  }

  function handleCountInput(category, gender, inputEl, isPartialRow) {
    var digits = extractDigits(inputEl.value);
    var requested = digits === '' ? 0 : Number(digits);
    var applied = setCount(category, gender, isPartialRow, requested, true);
    // 入力途中の空欄はそのままにし、数字以外や上限超えのときだけ表示を直す
    if (digits === '') {
      if (inputEl.value !== '') inputEl.value = '';
    } else if (applied !== requested || digits !== inputEl.value) {
      inputEl.value = applied;
    }
    render();
  }

  function resetAllState() {
    state = createInitialState();
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      // localStorage が使えない環境でもリセット処理は継続する
    }
    syncFormFromState();
    render();
  }

  function openResetConfirmDialog(onDecision) {
    var dialog = document.getElementById('reset-confirm-dialog');
    if (!dialog || typeof dialog.showModal !== 'function') {
      onDecision(window.confirm('入力内容と設定をすべてリセットします。リセットしてよろしいですか？'));
      return;
    }

    function handleClose() {
      dialog.removeEventListener('close', handleClose);
      onDecision(dialog.returnValue === 'yes');
    }

    dialog.returnValue = '';
    dialog.addEventListener('close', handleClose);
    dialog.showModal();
  }

  function confirmAndResetAllState() {
    openResetConfirmDialog(function (confirmed) {
      if (confirmed) resetAllState();
    });
  }

  function handleGenderModeChange(newMode) {
    state.genderMode = newMode;
    ['discount', 'fixed_weight', 'matrix'].forEach(function (mode) {
      document.getElementById('mode-config-' + mode).hidden = mode !== newMode;
    });
    render();
  }

  function getPayerCount() {
    // 途中参加は元の区分の内数なので、区分ごとの人数を足すだけでよい
    var total = 0;
    ['drink', 'no_drink', 'partial'].forEach(function (category) {
      var counts = state.categoryGenderCounts[category] || {};
      total += (Number(counts.male) || 0) + (Number(counts.female) || 0);
    });
    return total;
  }

  function updateRoundingUnitOptions() {
    var select = document.getElementById('select-rounding-unit');
    var units = calc.getDynamicRoundingUnits(state.totalBill, getPayerCount());
    var roundingUnitChanged = false;
    Array.prototype.forEach.call(select.options, function (option) {
      if (option.value === 'custom') return;
      var available = units.indexOf(Number(option.value)) !== -1;
      // iOS Safari 等では option[hidden] が無視され選択できてしまうため disabled も併用する
      option.hidden = !available;
      option.disabled = !available;
    });
    if (state.roundingUnit !== 'custom') {
      var desired = state.desiredRoundingUnit || calc.DEFAULT_ROUNDING_UNIT;
      var nextUnit = units.indexOf(desired) !== -1 ? desired : units[units.length - 1];
      if (nextUnit !== state.roundingUnit) {
        state.roundingUnit = nextUnit;
        roundingUnitChanged = true;
      }
    }
    return roundingUnitChanged;
  }

  function syncRoundingUnitControls() {
    var select = document.getElementById('select-rounding-unit');
    var customInput = document.getElementById('input-custom-rounding-unit');
    select.value = state.roundingUnit === 'custom' ? 'custom' : String(state.roundingUnit);
    customInput.hidden = state.roundingUnit !== 'custom';
    customInput.value = state.customRoundingUnit;
  }

  function getActiveRoundingUnit() {
    return state.roundingUnit === 'custom' ? Math.max(1, Number(state.customRoundingUnit) || 1) : Number(state.roundingUnit);
  }

  function buildCalculationCounts() {
    var calculationCounts = normalizeCategoryGenderCounts(state.categoryGenderCounts);
    calculationCounts.partialDetails = [];
    COUNT_CATEGORIES.forEach(function (category) {
      GENDERS.forEach(function (gender) {
        if (!state.partialParticipation[category][gender]) return;
        var total = calculationCounts[category][gender];
        var count = Math.min(state.partialCounts[category][gender] || 0, total);
        if (count <= 0) return;
        // 途中参加は内数: 元の区分からは途中参加の人数を除いて計算する
        calculationCounts[category][gender] = total - count;
        calculationCounts.partialDetails.push({ category: category, gender: gender, count: count });
      });
    });
    return calculationCounts;
  }

  function openCommanderConfirmDialog(onDecision) {
    var dialog = document.getElementById('commander-confirm-dialog');
    if (!dialog || typeof dialog.showModal !== 'function') {
      onDecision(window.confirm('手動指定の端数処理単位を使用します。司令に確認しましたか？'));
      return;
    }

    function handleClose() {
      dialog.removeEventListener('close', handleClose);
      onDecision(dialog.returnValue === 'yes');
    }

    dialog.addEventListener('close', handleClose);
    dialog.showModal();
  }

  function wireEvents() {
    onNumericInput(document.getElementById('input-total-bill'), function (e) {
      state.totalBill = parseCommaNumber(e.target.value);
      e.target.value = formatNumberWithCommas(state.totalBill);
      updateRoundingUnitOptions();
      syncRoundingUnitControls();
      render();
    });

    document.querySelectorAll('.count-row').forEach(function (row) {
      var category = row.dataset.category;
      var gender = row.dataset.gender || null;
      var displayEl = row.querySelector('[data-role="count-display"]');
      var isPartialRow = row.dataset.partial === 'true';
      row.querySelector('.btn-decrement').addEventListener('click', function () {
        handleCountChange(category, gender, -1, displayEl, isPartialRow);
      });
      row.querySelector('.btn-increment').addEventListener('click', function () {
        handleCountChange(category, gender, 1, displayEl, isPartialRow);
      });
      onNumericInput(displayEl, function () {
        handleCountInput(category, gender, displayEl, isPartialRow);
      });
      displayEl.addEventListener('focus', function () {
        displayEl.select();
      });
      displayEl.addEventListener('blur', function () {
        if (displayEl.value === '') displayEl.value = getCount(category, gender, isPartialRow);
        // 入力が終わったら、途中参加の人数を元の区分の人数以下に確定させる
        if (!isPartialRow && gender) {
          commitPartialClamp(category, gender);
          render();
        }
      });
      var partialToggle = row.querySelector('[data-role="partial-toggle"]');
      if (partialToggle) {
        partialToggle.addEventListener('change', function (e) {
          state.partialParticipation[category][gender] = e.target.checked;
          document.querySelectorAll('.count-row--partial[data-category="' + category + '"][data-gender="' + gender + '"]').forEach(function (partialRow) {
            partialRow.hidden = !e.target.checked;
          });
          render();
        });
      }
    });

    document.getElementById('button-reset-all').addEventListener('click', confirmAndResetAllState);

    document.querySelectorAll('input[name="gender-mode"]').forEach(function (radio) {
      radio.addEventListener('change', function (e) {
        if (e.target.checked) handleGenderModeChange(e.target.value);
      });
    });

    document.getElementById('discount-gender').addEventListener('change', function (e) {
      state.modeConfigs.discount.discountedGender = e.target.value;
      render();
    });
    wireSliderPair('discount-rate-slider', 'discount-rate', function (value) {
      state.modeConfigs.discount.discountRate = value / 100;
      render();
    });
    wireSliderPair('fixed-weight-male-slider', 'fixed-weight-male', function (value) {
      state.modeConfigs.fixed_weight.maleWeight = value;
      render();
    });
    wireSliderPair('fixed-weight-female-slider', 'fixed-weight-female', function (value) {
      state.modeConfigs.fixed_weight.femaleWeight = value;
      render();
    });

    document.querySelectorAll('.matrix-weight').forEach(function (input) {
      input.addEventListener('input', function (e) {
        var category = e.target.dataset.category;
        var gender = e.target.dataset.gender;
        state.modeConfigs.matrix.weights[category][gender] = Number(e.target.value) || 0;
        render();
      });
    });

    document.getElementById('select-rounding-unit').addEventListener('change', function (e) {
      if (e.target.value === 'custom') {
        openCommanderConfirmDialog(function (approved) {
          if (approved) {
            state.roundingUnit = 'custom';
          }
          syncRoundingUnitControls();
          render();
        });
        return;
      }
      state.desiredRoundingUnit = Number(e.target.value);
      state.roundingUnit = Number(e.target.value);
      syncRoundingUnitControls();
      render();
    });
    document.getElementById('input-custom-rounding-unit').addEventListener('input', function (e) {
      state.customRoundingUnit = Math.max(1, Number(e.target.value) || 1);
      render();
    });
    document.getElementById('select-rounding-method').addEventListener('change', function (e) {
      state.roundingMethod = e.target.value;
      render();
    });
    document.getElementById('select-remainder-policy').addEventListener('change', function (e) {
      state.remainderPolicy = e.target.value;
      syncRemainderPolicyControls();
      render();
    });
    onNumericInput(document.getElementById('input-organizer-limit'), function (e) {
      var text = extractDigits(e.target.value);
      state.organizerLimit = text === '' ? null : Number(text);
      e.target.value = text === '' ? '' : formatNumberWithCommas(state.organizerLimit);
      render();
    });
  }

  // ---- 描画 ----

  function formatYen(amount) {
    return Math.round(amount).toLocaleString('ja-JP') + '円';
  }

  function formatPerPersonCell(group) {
    var breakdown = group.perPersonAmounts;
    if (!breakdown || breakdown.length === 0) {
      return formatYen(group.roundedPerPerson);
    }
    if (breakdown.length === 1) {
      return formatYen(breakdown[0].amount);
    }
    // 金額が複数に分かれるときは、「○○円×n人」ごとに改行して表示する
    return breakdown
      .map(function (entry) {
        return '<span class="per-person-line">' + formatYen(entry.amount) + '×' + entry.count + '人</span>';
      })
      .join('');
  }

  function describeSplitError(splitResult) {
    switch (splitResult.error) {
      case 'FIXED_EXCEEDS_TOTAL':
        return '固定額の合計（' + formatYen(splitResult.fixedTotal) + '）が対象金額を超えています。固定額を見直してください。';
      case 'NO_REMAINING_PAYERS':
        return '固定額以外に負担する参加者がいないため、残りの ' + formatYen(splitResult.remainingBill) + ' を分けられません。';
      default:
        return '参加人数を入力してください（負担できる人数がいません）。';
    }
  }

  function buildResultTable(title, splitResult) {
    var wrapper = document.createElement('div');
    wrapper.className = 'result-block';

    var heading = document.createElement('h4');
    heading.textContent = title;
    wrapper.appendChild(heading);

    if (!splitResult.ok) {
      var errorMsg = document.createElement('p');
      errorMsg.className = 'result-error';
      errorMsg.textContent = describeSplitError(splitResult);
      wrapper.appendChild(errorMsg);
      return wrapper;
    }

    var table = document.createElement('table');
    table.className = 'result-table';
    var thead = document.createElement('thead');
    thead.innerHTML = '<tr><th scope="col">区分</th><th scope="col">人数</th><th scope="col">1人あたり</th><th scope="col">小計</th></tr>';
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    splitResult.groups.forEach(function (g) {
      if (g.count === 0) return;
      var row = document.createElement('tr');
      row.innerHTML =
        '<td>' + g.label + (g.isFixed ? '（固定額）' : '') + '</td>' +
        '<td>' + g.count + '人</td>' +
        '<td>' + formatPerPersonCell(g) + '</td>' +
        '<td>' + formatYen(g.subtotal) + '</td>';
      tbody.appendChild(row);
    });
    table.appendChild(tbody);

    var tfoot = document.createElement('tfoot');
    var isOrganizerPolicy = splitResult.remainderPolicy === calc.REMAINDER_POLICY.ORGANIZER;
    var isSurplusPolicy = splitResult.remainderPolicy === calc.REMAINDER_POLICY.SURPLUS;
    if (isSurplusPolicy) {
      var collectedSurplusRow = document.createElement('tr');
      collectedSurplusRow.innerHTML = '<td colspan="3">参加者からの徴収合計</td><td>' + formatYen(splitResult.roundedTotal) + '</td>';
      tfoot.appendChild(collectedSurplusRow);
      var surplusRow = document.createElement('tr');
      surplusRow.className = 'result-surplus';
      surplusRow.innerHTML = '<td colspan="3">余剰金</td><td>' + formatYen(splitResult.surplus) + '</td>';
      tfoot.appendChild(surplusRow);
    }
    if (isOrganizerPolicy) {
      var collectedRow = document.createElement('tr');
      collectedRow.innerHTML = '<td colspan="3">参加者からの徴収合計</td><td>' + formatYen(splitResult.roundedTotal) + '</td>';
      tfoot.appendChild(collectedRow);
      var organizerRow = document.createElement('tr');
      organizerRow.className = 'result-organizer';
      organizerRow.innerHTML = '<td colspan="3">幹事負担（端数）</td><td>' + formatYen(splitResult.organizerBurden) + '</td>';
      tfoot.appendChild(organizerRow);
    }
    var totalRow = document.createElement('tr');
    var checkedTotal = splitResult.roundedTotal + (splitResult.organizerBurden || 0) - (splitResult.surplus || 0);
    totalRow.innerHTML = '<td colspan="3">合計（検算）</td><td>' + formatYen(checkedTotal) + '</td>';
    tfoot.appendChild(totalRow);
    table.appendChild(tfoot);

    wrapper.appendChild(table);

    var adjustedGroups = splitResult.groups.filter(function (g) {
      return (Number(g.adjustment) || 0) !== 0;
    });
    adjustedGroups.forEach(function (adjustedGroup) {
      var adjustment = Number(adjustedGroup.adjustment) || 0;
      var sign = adjustment >= 0 ? '+' : '';
      var isSplitAcrossMembers = Array.isArray(adjustedGroup.perPersonAmounts) && adjustedGroup.perPersonAmounts.length > 1;
      var detail = isSplitAcrossMembers ? '（グループ内で1人ずつ配分。上表の「1人あたり」参照）' : '';
      var note = document.createElement('p');
      note.className = 'result-note';
      note.textContent =
        '端数調整: 「' + adjustedGroup.label + '」グループの合計に ' + sign + Math.round(adjustment).toLocaleString('ja-JP') + '円' + detail;
      wrapper.appendChild(note);
    });

    if (splitResult.fixedTotal > 0) {
      var fixedNote = document.createElement('p');
      fixedNote.className = 'result-note';
      fixedNote.textContent =
        '固定額: 合計 ' + formatYen(splitResult.fixedTotal) + '。残りの ' +
        formatYen(splitResult.totalBill - splitResult.fixedTotal) + ' をほかの参加者で分けています。';
      wrapper.appendChild(fixedNote);
    }

    if (isOrganizerPolicy && splitResult.organizerBurden > 0) {
      var organizerNote = document.createElement('p');
      organizerNote.className = 'result-note';
      organizerNote.textContent =
        '幹事負担: 端数の ' + formatYen(splitResult.organizerBurden) + ' は、幹事が自分の負担分とは別に支払います。';
      wrapper.appendChild(organizerNote);
    }

    if (isSurplusPolicy && splitResult.surplus > 0) {
      var surplusNote = document.createElement('p');
      surplusNote.className = 'result-note';
      surplusNote.textContent =
        '余剰金: ' + formatYen(splitResult.surplus) + ' 多く集まります（次回への繰越、寄付、幹事の取り分など）。';
      wrapper.appendChild(surplusNote);
    }

    var verify = document.createElement('p');
    verify.className = 'result-verify';
    verify.textContent = '過不足: ' + formatYen(splitResult.discrepancy);
    wrapper.appendChild(verify);

    return wrapper;
  }

  function render() {
    if (updateRoundingUnitOptions()) {
      syncRoundingUnitControls();
    }
    var activeRoundingUnit = getActiveRoundingUnit();
    var calculationCounts = buildCalculationCounts();
    var splitOptions = {
      remainderPolicy: state.remainderPolicy,
      organizerLimit: state.organizerLimit,
    };
    var baseGroups = calc.resolveGroups(state.genderMode, calculationCounts, state.modeConfigs[state.genderMode]);
    updateFixedAmountRows(baseGroups);
    var fixedAmountMap = buildFixedAmountMap(baseGroups);
    var groups = calc.applyFixedAmounts(baseGroups, fixedAmountMap);
    var currentResult = calc.calculateSplit(groups, state.totalBill, activeRoundingUnit, state.roundingMethod, splitOptions);
    lastCurrentResult = currentResult;

    var currentContainer = document.getElementById('results-current');
    currentContainer.innerHTML = '';
    currentContainer.appendChild(buildResultTable('現在の設定', currentResult));

    var plans = plansModule.generateComparisonPlans(calculationCounts, state.totalBill, activeRoundingUnit, state.roundingMethod, splitOptions);
    var plansContainer = document.getElementById('results-plans');
    plansContainer.innerHTML = '';
    document.getElementById('results-plans-note').hidden = Object.keys(fixedAmountMap).length === 0;
    plans.forEach(function (plan) {
      plansContainer.appendChild(buildResultTable(plan.label, plan.result));
    });

    persistState();
  }

  // ---- 自己チェック（?selfcheck 指定時のみ実行、通常のページロードでは動かない） ----

  function runSelfChecks() {
    var results = [];
    function assertEqual(name, actual, expected) {
      var pass = actual === expected;
      results.push({ name: name, pass: pass, actual: actual, expected: expected });
      console.assert(pass, name, { actual: actual, expected: expected });
    }

    // 均等割・端数なし
    var evenGroups = [{ id: 'a', label: 'A', count: 3, weight: 1 }];
    var evenResult = calc.calculateSplit(evenGroups, 3000, 100, 'up');
    assertEqual('even split discrepancy', evenResult.discrepancy, 0);

    // 割り切れないケース
    var unevenGroups = [
      { id: 'a', label: 'A', count: 3, weight: 1 },
      { id: 'b', label: 'B', count: 2, weight: 0.5 },
    ];
    var unevenResult = calc.calculateSplit(unevenGroups, 10000, 100, 'up');
    assertEqual('uneven split discrepancy', unevenResult.discrepancy, 0);
    assertEqual('uneven split reconciled to highest weight group', unevenResult.reconciledGroupId, 'a');
    var unevenSubtotalsFromPerPerson = unevenResult.groups.reduce(function (sum, g) {
      return sum + g.perPersonAmounts.reduce(function (s, entry) { return s + entry.amount * entry.count; }, 0);
    }, 0);
    assertEqual('uneven split per-person breakdown matches total bill', unevenSubtotalsFromPerPerson, 10000);

    // 1人だけのグループで端数調整により金額が変わるケース（PRレビュー指摘の再発防止）
    // 150円/1人/単位100円/切り上げ: roundedPerPerson=200円だが、調整後は150円になる。
    var singlePayerGroups = [{ id: 'a', label: 'A', count: 1, weight: 1 }];
    var singlePayerResult = calc.calculateSplit(singlePayerGroups, 150, 100, 'up');
    assertEqual('single payer adjusted subtotal', singlePayerResult.groups[0].subtotal, 150);
    assertEqual('single payer formatted cell uses adjusted amount', formatPerPersonCell(singlePayerResult.groups[0]), '150円');
    var singlePayerTable = buildResultTable('single payer note test', singlePayerResult);
    var singlePayerNotes = singlePayerTable.querySelectorAll('.result-note');
    assertEqual('single payer adjustment note is still shown', singlePayerNotes.length, 1);
    assertEqual(
      'single payer adjustment note states the adjustment amount',
      singlePayerNotes.length > 0 ? singlePayerNotes[0].textContent : null,
      '端数調整: 「A」グループの合計に -50円'
    );

    // 重み合計0
    var zeroResult = calc.calculateSplit([{ id: 'a', label: 'A', count: 0, weight: 0 }], 1000, 100, 'up');
    assertEqual('zero weight sum returns error', zeroResult.ok, false);
    assertEqual('zero weight sum error code', zeroResult.error, 'ZERO_WEIGHT_SUM');

    // roundAmount パターン
    assertEqual('round up 100', calc.roundAmount(1234, 100, 'up'), 1300);
    assertEqual('round down 100', calc.roundAmount(1234, 100, 'down'), 1200);
    assertEqual('round nearest 100', calc.roundAmount(1250, 100, 'nearest'), 1300);
    assertEqual('round up 1', calc.roundAmount(1234, 1, 'up'), 1234);
    assertEqual('round down 10', calc.roundAmount(1234, 10, 'down'), 1230);

    // 比較プリセットは常に検算が一致する
    var counts = {
      drink: { male: 3, female: 2 },
      no_drink: { male: 1, female: 1 },
      partial: { male: 1, female: 0 },
      no_charge: 1,
    };
    var plans = plansModule.generateComparisonPlans(counts, 50000, 100, 'up');
    plans.forEach(function (plan) {
      assertEqual('plan ' + plan.id + ' discrepancy', plan.result.ok ? plan.result.discrepancy : 0, 0);
    });

    var failed = results.filter(function (r) { return !r.pass; });
    console.log('EBAS selfcheck: ' + (results.length - failed.length) + '/' + results.length + ' passed');
    if (failed.length > 0) {
      console.error('EBAS selfcheck failures:', failed);
    }
  }

  function initUI() {
    buildFixedAmountRows();
    loadPersistedState();
    syncFormFromState();
    wireEvents();
    render();

    if (new URLSearchParams(location.search).has('selfcheck')) {
      runSelfChecks();
    }
  }

  document.addEventListener('DOMContentLoaded', initUI);
})(window, document);
