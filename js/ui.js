/*
 * EBAS ui.js
 * DOM操作・イベント配線。計算そのものは calc.js / plans.js に委譲する。
 */
(function (global, document) {
  'use strict';

  var calc = global.EBAS.calc;
  var plansModule = global.EBAS.plans;

  var STORAGE_KEY = 'ebas_state_v1';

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
      fixedAmount: shallowCopy(calc.DEFAULT_FIXED_AMOUNT_CONFIG),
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

  function normalizeFixedAmountConfig(config) {
    var defaults = calc.DEFAULT_FIXED_AMOUNT_CONFIG;
    config = config || {};
    return {
      enabled: Boolean(config.enabled),
      gender: config.gender === 'male' || config.gender === 'female' ? config.gender : defaults.gender,
      amount: typeof config.amount === 'number' && config.amount >= 0 ? Math.floor(config.amount) : defaults.amount,
    };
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
      if (saved.fixedAmount) state.fixedAmount = normalizeFixedAmountConfig(saved.fixedAmount);
      if (saved.remainderPolicy === calc.REMAINDER_POLICY.ORGANIZER || saved.remainderPolicy === calc.REMAINDER_POLICY.MEMBERS) {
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

  function parseCommaNumber(value) {
    var numericText = String(value || '').replace(/,/g, '').replace(/[^0-9]/g, '');
    return Number(numericText) || 0;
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
      display.textContent = value;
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

    document.getElementById('fixed-amount-enabled').checked = state.fixedAmount.enabled;
    document.getElementById('fixed-amount-config').hidden = !state.fixedAmount.enabled;
    document.getElementById('fixed-amount-gender').value = state.fixedAmount.gender;
    document.getElementById('fixed-amount-value').value = formatNumberWithCommas(state.fixedAmount.amount);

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
    document.getElementById('organizer-config').hidden = !isOrganizer;
    document.getElementById('select-rounding-method').disabled = isOrganizer;
    document.getElementById('rounding-method-hint').hidden = !isOrganizer;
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

  function handleCountChange(category, gender, delta, displayEl, isPartialRow) {
    var newValue;
    if (isPartialRow) {
      var partialCurrent = state.partialCounts[category][gender];
      newValue = Math.max(0, partialCurrent + delta);
      state.partialCounts[category][gender] = newValue;
    } else if (gender) {
      var current = state.categoryGenderCounts[category][gender];
      newValue = Math.max(0, current + delta);
      state.categoryGenderCounts[category][gender] = newValue;
    } else {
      newValue = Math.max(0, state.categoryGenderCounts[category] + delta);
      state.categoryGenderCounts[category] = newValue;
    }
    displayEl.textContent = newValue;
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
    var total = 0;
    ['drink', 'no_drink', 'partial'].forEach(function (category) {
      var counts = state.categoryGenderCounts[category] || {};
      total += (Number(counts.male) || 0) + (Number(counts.female) || 0);
    });
    ['drink', 'no_drink'].forEach(function (category) {
      ['male', 'female'].forEach(function (gender) {
        if (state.partialParticipation[category][gender]) {
          total += Number(state.partialCounts[category][gender]) || 0;
        }
      });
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
    ['drink', 'no_drink'].forEach(function (category) {
      ['male', 'female'].forEach(function (gender) {
        if (!state.partialParticipation[category][gender]) return;
        var count = state.partialCounts[category][gender] || 0;
        if (count <= 0) return;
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
    document.getElementById('input-total-bill').addEventListener('input', function (e) {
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

    document.getElementById('fixed-amount-enabled').addEventListener('change', function (e) {
      state.fixedAmount.enabled = e.target.checked;
      document.getElementById('fixed-amount-config').hidden = !e.target.checked;
      render();
    });
    document.getElementById('fixed-amount-gender').addEventListener('change', function (e) {
      state.fixedAmount.gender = e.target.value;
      render();
    });
    document.getElementById('fixed-amount-value').addEventListener('input', function (e) {
      state.fixedAmount.amount = parseCommaNumber(e.target.value);
      e.target.value = formatNumberWithCommas(state.fixedAmount.amount);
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
    document.getElementById('input-organizer-limit').addEventListener('input', function (e) {
      var text = String(e.target.value || '').replace(/[^0-9]/g, '');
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
    return breakdown
      .map(function (entry) {
        return formatYen(entry.amount) + '×' + entry.count + '人';
      })
      .join(' + ');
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
    totalRow.innerHTML = '<td colspan="3">合計（検算）</td><td>' + formatYen(splitResult.roundedTotal + (splitResult.organizerBurden || 0)) + '</td>';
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
    var groups = calc.applyFixedAmount(
      calc.resolveGroups(state.genderMode, calculationCounts, state.modeConfigs[state.genderMode]),
      state.fixedAmount
    );
    var currentResult = calc.calculateSplit(groups, state.totalBill, activeRoundingUnit, state.roundingMethod, splitOptions);

    var currentContainer = document.getElementById('results-current');
    currentContainer.innerHTML = '';
    currentContainer.appendChild(buildResultTable('現在の設定', currentResult));

    var plans = plansModule.generateComparisonPlans(calculationCounts, state.totalBill, activeRoundingUnit, state.roundingMethod, splitOptions);
    var plansContainer = document.getElementById('results-plans');
    plansContainer.innerHTML = '';
    document.getElementById('results-plans-note').hidden = !state.fixedAmount.enabled;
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
