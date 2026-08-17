// 自动生成 by register_new_tool（standard-toolkit）；可手工编辑，重启 runtime 后重新扫描入库。
export default {
  "name": "temp_convert",
  "description": "温度单位换算：摄氏/华氏/开尔文互转（c/f/k），输入数值和单位返回换算结果",
  "parameters": {
    "type": "object",
    "properties": {
      "value": {
        "type": "number",
        "description": "温度数值，如 100"
      },
      "from": {
        "type": "string",
        "description": "源单位：c=摄氏度，f=华氏度，k=开尔文"
      },
      "to": {
        "type": "string",
        "description": "目标单位：c=摄氏度，f=华氏度，k=开尔文"
      }
    },
    "required": [
      "value",
      "from",
      "to"
    ]
  },
  "output": {
    "schema": {
      "type": "object",
      "properties": {
        "ok": {
          "type": "boolean"
        },
        "text": {
          "type": "string"
        },
        "result": {
          "type": "number"
        },
        "error": {
          "type": "string"
        }
      }
    },
    "render": function(args, value) {
      if (!value.ok) return [{ type: 'text', text: '❌ ' + (value.error || '换算失败') }]
      return [{ type: 'text', text: value.text }]
    }
  },
  "execute": async function anonymous(args,exec
) {
return (async (args, exec) => {
  const value = Number(args.value);
  const from = String(args.from || '').trim().toLowerCase();
  const to = String(args.to || '').trim().toLowerCase();
  if (!Number.isFinite(value)) return { ok: false, error: 'value 必须是数字' };
  const unitMap = { c: '摄氏度', f: '华氏度', k: '开尔文' };
  if (!(from in unitMap) || !(to in unitMap)) return { ok: false, error: 'from/to 必须是 c/f/k 之一' };
  let celsius;
  if (from === 'c') celsius = value;
  else if (from === 'f') celsius = ((value - 32) * 5) / 9;
  else celsius = value - 273.15;
  let result;
  if (to === 'c') result = celsius;
  else if (to === 'f') result = (celsius * 9) / 5 + 32;
  else result = celsius + 273.15;
  result = Math.round(result * 100) / 100;
  return { ok: true, value, from, to, result, text: `${value}${unitMap[from]} = ${result}${unitMap[to]}` };
})(args, exec)
},
  "metadata": {
    "triggerKeywords": [
      "温度换算",
      "温度转换",
      "摄氏",
      "华氏",
      "开尔文",
      "摄氏度"
    ],
    "strongKeywords": [
      "温度换算",
      "温度转换"
    ],
    "smoke": {
      "value": 100,
      "from": "c",
      "to": "f"
    }
  }
}
