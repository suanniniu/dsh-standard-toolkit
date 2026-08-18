// 自动生成 by register_new_tool（standard-toolkit）；可手工编辑，重启 runtime 后重新扫描入库。
export default {
  "name": "days_between",
  "description": "计算两个日期（YYYY-MM-DD）之间相隔的自然日天数，返回结构化结果，用于排班、休假、算假期天数",
  "parameters": {
    "properties": {
      "date1": {
        "description": "第一个日期，格式 YYYY-MM-DD 或 \"today\"，如 2026-08-01",
        "type": "string"
      },
      "date2": {
        "description": "第二个日期，格式 YYYY-MM-DD 或 \"today\"，如 2026-08-16（默认为今天）",
        "type": "string"
      }
    },
    "required": [
      "date1"
    ],
    "type": "object"
  },
  "output": {
    "render": function(args, value) {
      if (!value.ok) return [{ type: 'text', text: '❌ ' + (value.error ?? '计算失败') }]
      return [{ type: 'text', text: value.text }]
    },
    "schema": {
      "properties": {
        "diff_days": {
          "description": "相隔自然日天数",
          "type": "number"
        },
        "earlier": {
          "description": "较早日期",
          "type": "string"
        },
        "error": {
          "description": "错误信息",
          "type": "string"
        },
        "inclusive_days": {
          "description": "含首尾两天的天数",
          "type": "number"
        },
        "later": {
          "description": "较晚日期",
          "type": "string"
        },
        "ok": {
          "type": "boolean"
        },
        "text": {
          "description": "完整文本展示",
          "type": "string"
        }
      },
      "type": "object"
    }
  },
  "execute": async function anonymous(args,exec
) {
return (async (args, exec) => {
  const today = new Date().toISOString().slice(0, 10);
  const parseDate = (input) => {
    if (!input || input.toLowerCase() === 'today') return today;
    return String(input).trim();
  };
  const d1 = parseDate(args.date1);
  const d2 = parseDate(args.date2);
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  if (!DATE_RE.test(d1) || !DATE_RE.test(d2)) {
    return { ok: false, error: '日期格式应为 YYYY-MM-DD 或 "today"，例如 2026-08-01，请检查输入' };
  }
  const valid = (y, m, d) => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  };
  const p1 = d1.split('-').map(Number);
  const p2 = d2.split('-').map(Number);
  if (!valid(p1[0], p1[1], p1[2]) || !valid(p2[0], p2[1], p2[2])) {
    return { ok: false, error: '日期无效（如不存在的月份或日期），请检查后重试' };
  }
  // 用 UTC 解析，避免本地时区导致跨日偏移
  const t1 = Date.parse(d1 + 'T00:00:00Z');
  const t2 = Date.parse(d2 + 'T00:00:00Z');
  const diffDays = Math.round(Math.abs(t2 - t1) / 86400000);
  const earlier = t1 <= t2 ? d1 : d2;
  const later = t1 <= t2 ? d2 : d1;
  const text = [
    '📅 日期间隔统计',
    '较早日期：' + earlier,
    '较晚日期：' + later,
    '相隔天数：' + diffDays + ' 天',
    '含首尾两天：' + (diffDays + 1) + ' 天（排班/休假常按此算）',
    '说明：按自然日计算，两个日期相差 ' + diffDays + ' 天；把两端日期都算上共 ' + (diffDays + 1) + ' 天。'
  ].join('\n');
  return { ok: true, diff_days: diffDays, inclusive_days: diffDays + 1, earlier: earlier, later: later, text: text };
})(args, exec)
},
  "metadata": {
    "triggerKeywords": [
      "日期",
      "天数",
      "间隔",
      "排班",
      "休假",
      "自然日"
    ],
    "strongKeywords": [
      "隔多少天",
      "相隔天数",
      "算几天",
      "日期间隔",
      "差多少天",
      "休假天数",
      "排班天数"
    ],
    "smoke": {
      "date1": "2026-08-01",
      "date2": "2026-08-16"
    }
  }
}
