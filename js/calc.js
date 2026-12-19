/*
 * EBAS calc.js
 * 重み → 金額の計算ロジック。DOM には一切触れない純粋関数のみで構成する。
 */
(function (global) {
  'use strict';

  // ---- カテゴリ定数 ----
  var CATEGORY = {
    DRINK: 'drink',
    NO_DRINK: 'no_drink',
    PARTIAL: 'partial',
    NO_CHARGE: 'no_charge',
  };

  var CATEGORY_LABELS = {
    drink: 'アルコールあり',
    no_drink: 'アルコールなし',
    partial: '途中参加',
    no_charge: '無賃扱い',
  };

  var CATEGORY_ORDER = [CATEGORY.DRINK, CATEGORY.NO_DRINK, CATEGORY.PARTIAL, CATEGORY.NO_CHARGE];

  // カテゴリごとの基本重み（性別調整前）
  var BASE_CATEGORY_WEIGHT = {
    drink: 1.0,
    no_drink: 0.8,
    partial: 0.5,
    no_charge: 0.0,
  };

  var GENDER_LABELS = { male: '男性', female: '女性' };

  // ---- 性別調整方式 ----
  var GENDER_MODE = {
    DISCOUNT: 'discount',
    FIXED_WEIGHT: 'fixed_weight',
    MATRIX: 'matrix',
  };

  var DEFAULT_DISCOUNT_CONFIG = { discountedGender: 'female', discountRate: 0.2 };
  var DEFAULT_FIXED_GENDER_WEIGHT = { maleWeight: 1.0, femaleWeight: 0.7 };
  var DEFAULT_CATEGORY_GENDER_MATRIX = {
    weights: {
      drink: { male: 1.0, female: 0.8 },
      no_drink: { male: 0.8, female: 0.6 },
      partial: { male: 0.5, female: 0.4 },
    },
  };

  // ---- 端数処理定数 ----
  var ROUNDING_UNIT = { YEN_1: 1, YEN_10: 10, YEN_100: 100, YEN_500: 500, YEN_1000: 1000, YEN_5000: 5000, YEN_10000: 10000 };
  var ROUNDING_METHOD = { UP: 'up', DOWN: 'down', NEAREST: 'nearest' };
  var DEFAULT_ROUNDING_UNIT = ROUNDING_UNIT.YEN_10;
  var DEFAULT_ROUNDING_METHOD = ROUNDING_METHOD.NEAREST;
  // 端数処理で「ちょうど整数」とみなす許容誤差（単位あたり）
  var ROUNDING_EPSILON = 1e-9;

  // ---- 端数の負担方法 ----
  // MEMBERS: 端数処理で生じた差額を参加者1人ずつに配分し、徴収合計を対象金額に一致させる（従来の方式）
  // ORGANIZER: 1人あたりを切り捨て、不足分を幹事が負担する（上限を超える分だけ参加者に配分）
  // SURPLUS: 1人あたりを切り上げ、全員なるべく同じ額にする。集めすぎた分は余剰金とする
  var REMAINDER_POLICY = { MEMBERS: 'members', ORGANIZER: 'organizer', SURPLUS: 'surplus' };
  var DEFAULT_REMAINDER_POLICY = REMAINDER_POLICY.MEMBERS;

  // ---- 固定額指定（任意） ----
  // 固定額を新しく指定するときの初期値（円）
  var DEFAULT_FIXED_AMOUNT = 3000;


  /**
   * 精算対象金額と負担対象人数から表示可能な端数処理単位を返す。
   * 金額単体では精算対象金額の1/10以下となる一般的な円単位を候補にし、
   * 負担対象人数がいる場合は1人あたりの金額が粗くなりすぎないよう上限を抑える。
   * @param {number} totalBill
   * @param {number} [payerCount]
   * @returns {Array<number>}
   */
  function getDynamicRoundingUnits(totalBill, payerCount) {
    var availableUnits = [1, 10, 100, 500, 1000, 5000, 10000];
    var bill = Math.max(0, Number(totalBill) || 0);
    var maxAmount = bill / 10;
    var count = Math.max(0, Number(payerCount) || 0);
    if (count > 0) {
      maxAmount = Math.min(maxAmount, bill / (count * 8));
    }

    return availableUnits.filter(function (unit) {
      return unit <= Math.max(1, maxAmount);
    });
  }

  /**
   * 指定した単位・方式で金額を丸める。
   * @param {number} amount
   * @param {number} unit
   * @param {string} method
   * @returns {number}
   */
  function roundAmount(amount, unit, method) {
    var scaled = amount / unit;
    // 浮動小数点の誤差（例: 490 が 489.99999999999994 になる）で切り捨て・切り上げが
    // 1単位ずれないよう、整数にごく近い値は整数とみなす
    var nearestInteger = Math.round(scaled);
    if (Math.abs(scaled - nearestInteger) < ROUNDING_EPSILON) {
      scaled = nearestInteger;
    }
    var roundedScaled;
    switch (method) {
      case ROUNDING_METHOD.UP:
        roundedScaled = Math.ceil(scaled);
        break;
      case ROUNDING_METHOD.DOWN:
        roundedScaled = Math.floor(scaled);
        break;
      case ROUNDING_METHOD.NEAREST:
        roundedScaled = Math.round(scaled);
        break;
      default:
        throw new Error('Unknown rounding method: ' + method);
    }
    return roundedScaled * unit;
  }

  // ---- 性別調整方式ごとのリゾルバ（すべて DOM 非依存の純粋関数） ----

  function buildPartialLabel(detail) {
    return CATEGORY_LABELS.partial + '（' + CATEGORY_LABELS[detail.category] + '）・' + GENDER_LABELS[detail.gender];
  }

  /**
   * 途中参加グループの id。カテゴリ×性別ごとに1つなので、入力の並びに関係なく同じ id になる。
   * （固定額指定などで id を保存するため、安定している必要がある）
   */
  function buildPartialGroupId(category, gender) {
    return 'partial_' + category + '_' + gender;
  }

  function getPartialDetails(categoryGenderCounts) {
    return Array.isArray(categoryGenderCounts.partialDetails) ? categoryGenderCounts.partialDetails : [];
  }

  /**
   * drink/no_drink/partial の3カテゴリ×2性別のグループを作る共通ヘルパー。
   * 途中参加の内訳（partialDetails）は、表示上わかりやすいよう元のカテゴリ×性別グループの直後に並べる。
   * 末尾に無賃扱い（重み 0）グループを加える。
   * @param {Object} categoryGenderCounts
   * @param {function(string, string): number} weightFor (category, gender) → 重み。途中参加は category='partial'
   * @returns {Array<{id:string, label:string, gender?:string, count:number, weight:number}>}
   */
  function buildGroups(categoryGenderCounts, weightFor) {
    var groups = [];
    var partialDetails = getPartialDetails(categoryGenderCounts);
    var categories = [CATEGORY.DRINK, CATEGORY.NO_DRINK, CATEGORY.PARTIAL];
    var genders = ['male', 'female'];
    for (var i = 0; i < categories.length; i++) {
      var category = categories[i];
      var counts = categoryGenderCounts[category] || { male: 0, female: 0 };
      for (var j = 0; j < genders.length; j++) {
        var gender = genders[j];
        groups.push({
          id: category + '_' + gender,
          label: CATEGORY_LABELS[category] + '・' + GENDER_LABELS[gender],
          gender: gender,
          count: counts[gender] || 0,
          weight: weightFor(category, gender),
        });
        partialDetails.forEach(function (detail) {
          if (detail.category !== category || detail.gender !== gender) return;
          groups.push({
            id: buildPartialGroupId(detail.category, detail.gender),
            label: buildPartialLabel(detail),
            gender: detail.gender,
            count: detail.count || 0,
            weight: weightFor(CATEGORY.PARTIAL, detail.gender),
          });
        });
      }
    }
    groups.push({
      id: CATEGORY.NO_CHARGE,
      label: CATEGORY_LABELS.no_charge,
      count: categoryGenderCounts.no_charge || 0,
      weight: 0,
    });
    return groups;
  }

  /**
   * 方式A：割引率。指定した性別だけ (1 - discountRate) を掛ける。
   */
  function resolveGroupsModeA(categoryGenderCounts, discountConfig) {
    var cfg = discountConfig || DEFAULT_DISCOUNT_CONFIG;
    var multiplier = { male: 1, female: 1 };
    multiplier[cfg.discountedGender] = 1 - cfg.discountRate;
    return buildGroups(categoryGenderCounts, function (category, gender) {
      return BASE_CATEGORY_WEIGHT[category] * multiplier[gender];
    });
  }

  /**
   * 方式B：性別固定重み。性別ごとの重みをカテゴリ基本重みに掛け合わせる。
   */
  function resolveGroupsModeB(categoryGenderCounts, fixedWeightConfig) {
    var cfg = fixedWeightConfig || DEFAULT_FIXED_GENDER_WEIGHT;
    var multiplier = { male: cfg.maleWeight, female: cfg.femaleWeight };
    return buildGroups(categoryGenderCounts, function (category, gender) {
      return BASE_CATEGORY_WEIGHT[category] * multiplier[gender];
    });
  }

  /**
   * 方式C：カテゴリ×性別の直接重み行列。カテゴリ基本重みは使わない。
   */
  function resolveGroupsModeC(categoryGenderCounts, matrixConfig) {
    var cfg = matrixConfig || DEFAULT_CATEGORY_GENDER_MATRIX;
    return buildGroups(categoryGenderCounts, function (category, gender) {
      return cfg.weights[category][gender];
    });
  }

  /**
   * 性別調整方式に応じてリゾルバを呼び分ける。ui.js は常にこれ経由で呼ぶ。
   */
  function resolveGroups(mode, categoryGenderCounts, modeConfig) {
    switch (mode) {
      case GENDER_MODE.DISCOUNT:
        return resolveGroupsModeA(categoryGenderCounts, modeConfig);
      case GENDER_MODE.FIXED_WEIGHT:
        return resolveGroupsModeB(categoryGenderCounts, modeConfig);
      case GENDER_MODE.MATRIX:
        return resolveGroupsModeC(categoryGenderCounts, modeConfig);
      default:
        throw new Error('Unknown gender mode: ' + mode);
    }
  }

  /**
   * 固定額指定を適用する。fixedAmounts に id があるグループに fixedAmount を付ける。
   * 重みが 0 のグループ（例: 方式Bで女性の重みを 0 にした場合）でも、指定した固定額を優先する。
   * 無賃扱いは常に対象外。元の配列は変更せず、新しい配列を返す。
   * @param {Array} groups resolveGroups の戻り値
   * @param {Object<string, number>} fixedAmounts グループ id → 1人あたり固定額（円）
   * @returns {Array}
   */
  function applyFixedAmounts(groups, fixedAmounts) {
    if (!fixedAmounts) {
      return groups;
    }
    return groups.map(function (g) {
      if (!Object.prototype.hasOwnProperty.call(fixedAmounts, g.id) || g.id === CATEGORY.NO_CHARGE) {
        return g;
      }
      var copy = {};
      for (var key in g) {
        if (Object.prototype.hasOwnProperty.call(g, key)) copy[key] = g[key];
      }
      copy.fixedAmount = Math.max(0, Math.floor(Number(fixedAmounts[g.id]) || 0));
      return copy;
    });
  }

  /**
   * 参加人数がいるグループを重みの大きい順（同点は元の並び順）に並べ、
   * 1人ずつの「席」の配列にする。端数の配分先を決めるのに使う。
   * @param {Array} groupResults
   * @returns {Array<{group:Object, memberIndex:number}>}
   */
  function buildWeightOrderedSeats(groupResults) {
    var eligible = groupResults.filter(function (g) {
      return g.count > 0 && !g.isFixed;
    });
    var sorted = eligible.slice().sort(function (a, b) {
      return b.weight - a.weight;
    });
    var seats = [];
    sorted.forEach(function (g) {
      for (var i = 0; i < g.count; i++) {
        seats.push({ group: g, memberIndex: i });
      }
    });
    return seats;
  }

  /**
   * 席の配列を先頭（pointer）から順に見て、負の金額にならない席へ amount を加算する。
   * @returns {boolean} 加算できた場合 true
   */
  function applySeatAdjustment(seats, pointer, amount) {
    for (var tries = 0; tries < seats.length; tries++) {
      var index = pointer.value % seats.length;
      pointer.value += 1;
      var seat = seats[index];
      var current = seat.group.memberAmounts[seat.memberIndex];
      var next = current + amount;
      if (next >= 0) {
        seat.group.memberAmounts[seat.memberIndex] = next;
        return true;
      }
    }
    return false;
  }

  /**
   * 端数処理後に生じた差額を、重みの大きいグループの参加者から1人ずつ「単位」刻みで配分する。
   * 差額が単位で割り切れない端数は、最後の1人にそのまま反映する。
   * @param {Array} groupResults
   * @param {number} diff
   * @param {number} unit
   */
  function distributeDiffAmongMembers(groupResults, diff, unit) {
    var seats = buildWeightOrderedSeats(groupResults);
    if (seats.length === 0) {
      return;
    }

    var absDiff = Math.abs(diff);
    var unitStep = diff < 0 ? -unit : unit;
    var stepsNeeded = Math.floor(absDiff / unit);
    var remainder = diff - stepsNeeded * unitStep;

    var pointer = { value: 0 };
    for (var s = 0; s < stepsNeeded; s++) {
      if (!applySeatAdjustment(seats, pointer, unitStep)) {
        break;
      }
    }
    if (remainder !== 0) {
      applySeatAdjustment(seats, pointer, remainder);
    }
  }

  /**
   * 1人あたり金額の配列を、金額ごとに「何人がいくら払うか」の内訳にまとめる。
   * @param {Array<number>} memberAmounts
   * @returns {Array<{amount:number, count:number}>} 金額の高い順
   */
  function summarizeMemberAmounts(memberAmounts) {
    var counts = {};
    var order = [];
    memberAmounts.forEach(function (amount) {
      var key = String(amount);
      if (!(key in counts)) {
        counts[key] = 0;
        order.push(amount);
      }
      counts[key] += 1;
    });
    return order
      .sort(function (a, b) {
        return b - a;
      })
      .map(function (amount) {
        return { amount: amount, count: counts[String(amount)] };
      });
  }

  /**
   * 正規化済みグループと全体会計から、各グループの1人あたり金額・小計を計算する。
   *
   * - fixedAmount を持つグループ（固定額指定）は1人あたりその金額を支払う。
   *   対象金額から固定額の合計を引いた残りを、ほかのグループで重みに応じて分ける。
   * - 端数の負担方法（options.remainderPolicy）:
   *   - MEMBERS（既定）: 端数処理後に生じた差額を、参加人数がいるグループの中で重みが大きい方から
   *     参加者1人ずつに「単位」刻みで配分する（同点の場合は CATEGORY_ORDER 順で先に現れた方から）。
   *     徴収合計は常に対象金額と一致する。
   *   - ORGANIZER: 1人あたりを単位で切り捨て、不足分を幹事が負担する（organizerBurden）。
   *     options.organizerLimit（円）を指定した場合、上限を超える分だけ MEMBERS と同じ方法で参加者に配分する。
   *   - SURPLUS: 1人あたりを単位で切り上げ、グループ内は全員同じ額にする。集めすぎた分は余剰金（surplus）とする。
   * - いずれの場合も「1人あたり×人数」の合計は小計と一致する
   *   （1グループ内で金額が複数種類になる場合は groups[].perPersonAmounts に内訳を持つ）。
   *
   * @param {Array<{id, label, count, weight, fixedAmount?}>} groups
   * @param {number} totalBill
   * @param {number} [roundingUnit]
   * @param {string} [roundingMethod]
   * @param {{remainderPolicy?:string, organizerLimit?:number|null}} [options]
   * @returns {{ok:boolean, error?:string, groups?:Array, unitPrice?:number, totalBill?:number, roundedTotal?:number, organizerBurden?:number, surplus?:number, fixedTotal?:number, discrepancy?:number, reconciledGroupIds?:Array<string>, reconciledGroupId?:string|null}}
   */
  function calculateSplit(groups, totalBill, roundingUnit, roundingMethod, options) {
    var unit = roundingUnit || DEFAULT_ROUNDING_UNIT;
    var opts = options || {};
    var policy = opts.remainderPolicy || DEFAULT_REMAINDER_POLICY;
    var isOrganizerPolicy = policy === REMAINDER_POLICY.ORGANIZER;
    var isSurplusPolicy = policy === REMAINDER_POLICY.SURPLUS;
    // 幹事負担では集めすぎを防ぐため常に切り捨て、余剰を出す方式では不足を防ぐため常に切り上げる
    var method = roundingMethod || DEFAULT_ROUNDING_METHOD;
    if (isOrganizerPolicy) method = ROUNDING_METHOD.DOWN;
    if (isSurplusPolicy) method = ROUNDING_METHOD.UP;
    var organizerLimit = opts.organizerLimit;
    var hasOrganizerLimit = typeof organizerLimit === 'number' && isFinite(organizerLimit) && organizerLimit >= 0;

    function isFixedGroup(g) {
      return typeof g.fixedAmount === 'number' && g.count > 0;
    }

    var fixedTotal = 0;
    var weightedSum = 0;
    for (var i = 0; i < groups.length; i++) {
      if (isFixedGroup(groups[i])) {
        fixedTotal += groups[i].fixedAmount * groups[i].count;
      } else {
        weightedSum += groups[i].count * groups[i].weight;
      }
    }

    if (fixedTotal > totalBill) {
      return { ok: false, error: 'FIXED_EXCEEDS_TOTAL', fixedTotal: fixedTotal, totalBill: totalBill };
    }

    var remainingBill = totalBill - fixedTotal;

    if (!(weightedSum > 0)) {
      if (fixedTotal === 0) {
        return { ok: false, error: 'ZERO_WEIGHT_SUM' };
      }
      if (remainingBill > 0) {
        // 固定額以外に負担する人がいないため、残額を配分できない
        return { ok: false, error: 'NO_REMAINING_PAYERS', fixedTotal: fixedTotal, remainingBill: remainingBill };
      }
    }

    var unitPrice = weightedSum > 0 ? remainingBill / weightedSum : 0;

    var groupResults = groups.map(function (g) {
      var isFixed = isFixedGroup(g);
      var rawPerPerson = isFixed ? g.fixedAmount : unitPrice * g.weight;
      var roundedPerPerson = 0;
      if (g.count > 0) {
        roundedPerPerson = isFixed ? g.fixedAmount : roundAmount(rawPerPerson, unit, method);
      }
      return {
        id: g.id,
        label: g.label,
        gender: g.gender,
        count: g.count,
        weight: g.weight,
        isFixed: isFixed,
        rawPerPerson: rawPerPerson,
        roundedPerPerson: roundedPerPerson,
        memberAmounts: g.count > 0 ? new Array(g.count).fill(roundedPerPerson) : [],
        subtotal: roundedPerPerson * g.count,
        adjustment: 0,
        perPersonAmounts: [],
      };
    });

    var roundedTotalBeforeReconcile = groupResults.reduce(function (sum, g) {
      return sum + g.subtotal;
    }, 0);
    var diff = totalBill - roundedTotalBeforeReconcile;
    var organizerBurden = 0;
    var surplus = 0;

    if (isSurplusPolicy) {
      // 切り上げなので diff <= 0（集めすぎ）。配分せず、そのまま余剰金とする。
      // diff が 0 のとき -0 にならないようにする（表示が「-0円」になるため）
      surplus = diff < 0 ? -diff : 0;
    } else if (isOrganizerPolicy) {
      // 切り捨てなので diff >= 0（不足分）。上限を超える分だけ参加者へ配分し、残りを幹事が負担する。
      var toDistribute = 0;
      if (hasOrganizerLimit && diff > organizerLimit) {
        var excess = diff - organizerLimit;
        toDistribute = Math.min(diff, Math.ceil(excess / unit) * unit);
      }
      if (toDistribute > 0) {
        distributeDiffAmongMembers(groupResults, toDistribute, unit);
      }
      organizerBurden = diff - toDistribute;
    } else if (diff !== 0) {
      distributeDiffAmongMembers(groupResults, diff, unit);
    }

    var reconciledGroupIds = [];
    groupResults.forEach(function (g) {
      var newSubtotal = g.memberAmounts.reduce(function (sum, amount) {
        return sum + amount;
      }, 0);
      g.adjustment = newSubtotal - g.roundedPerPerson * g.count;
      g.subtotal = newSubtotal;
      g.perPersonAmounts = summarizeMemberAmounts(g.memberAmounts);
    });
    buildWeightOrderedSeats(groupResults)
      .map(function (seat) { return seat.group; })
      .filter(function (g, index, arr) { return arr.indexOf(g) === index; })
      .forEach(function (g) {
        if (g.adjustment !== 0) {
          reconciledGroupIds.push(g.id);
        }
      });

    var roundedTotal = groupResults.reduce(function (sum, g) {
      return sum + g.subtotal;
    }, 0);

    return {
      ok: true,
      groups: groupResults,
      unitPrice: unitPrice,
      totalBill: totalBill,
      roundedTotal: roundedTotal,
      fixedTotal: fixedTotal,
      remainderPolicy: policy,
      organizerBurden: organizerBurden,
      surplus: surplus,
      discrepancy: roundedTotal + organizerBurden - surplus - totalBill,
      reconciledGroupIds: reconciledGroupIds,
      reconciledGroupId: reconciledGroupIds.length > 0 ? reconciledGroupIds[0] : null,
    };
  }

  global.EBAS = global.EBAS || {};
  global.EBAS.calc = {
    CATEGORY: CATEGORY,
    CATEGORY_LABELS: CATEGORY_LABELS,
    CATEGORY_ORDER: CATEGORY_ORDER,
    BASE_CATEGORY_WEIGHT: BASE_CATEGORY_WEIGHT,
    GENDER_LABELS: GENDER_LABELS,
    GENDER_MODE: GENDER_MODE,
    DEFAULT_DISCOUNT_CONFIG: DEFAULT_DISCOUNT_CONFIG,
    DEFAULT_FIXED_GENDER_WEIGHT: DEFAULT_FIXED_GENDER_WEIGHT,
    DEFAULT_CATEGORY_GENDER_MATRIX: DEFAULT_CATEGORY_GENDER_MATRIX,
    ROUNDING_UNIT: ROUNDING_UNIT,
    ROUNDING_METHOD: ROUNDING_METHOD,
    DEFAULT_ROUNDING_UNIT: DEFAULT_ROUNDING_UNIT,
    DEFAULT_ROUNDING_METHOD: DEFAULT_ROUNDING_METHOD,
    REMAINDER_POLICY: REMAINDER_POLICY,
    DEFAULT_REMAINDER_POLICY: DEFAULT_REMAINDER_POLICY,
    DEFAULT_FIXED_AMOUNT: DEFAULT_FIXED_AMOUNT,
    getDynamicRoundingUnits: getDynamicRoundingUnits,
    roundAmount: roundAmount,
    resolveGroupsModeA: resolveGroupsModeA,
    resolveGroupsModeB: resolveGroupsModeB,
    resolveGroupsModeC: resolveGroupsModeC,
    resolveGroups: resolveGroups,
    buildPartialGroupId: buildPartialGroupId,
    applyFixedAmounts: applyFixedAmounts,
    calculateSplit: calculateSplit,
  };
})(window);
