// 自动生成 by register_new_tool（standard-toolkit）；可手工编辑，重启 runtime 后重新扫描入库。
export default {
  "name": "text_stats",
  "description": "统计一段文本的总字符数、行数、中文字数，返回结构化结果（纯文本，无需文件）",
  "parameters": {
    "type": "object",
    "properties": {
      "text": {
        "type": "string",
        "description": "要统计的文本内容"
      }
    },
    "required": [
      "text"
    ]
  },
  "output": {
    "schema": {
      "type": "object",
      "properties": {
        "preview": {
          "type": "string"
        },
        "total_chars": {
          "type": "number"
        },
        "line_count": {
          "type": "number"
        },
        "non_empty_line_count": {
          "type": "number"
        },
        "han_char_count": {
          "type": "number"
        },
        "cjk_punct_count": {
          "type": "number"
        },
        "han_and_punct_count": {
          "type": "number"
        },
        "note": {
          "type": "string"
        }
      }
    },
    "render": function(args, value) {
      if (!value.ok) return [{ type: 'text', text: 'text_stats 失败：' + (value.error ?? '未知错误') }]
      const t = value
      const lines = [
        '📊 文本统计结果',
        '预览：' + t.preview,
        '总字符数：' + t.total_chars,
        '行数：' + t.line_count + '（非空行 ' + t.non_empty_line_count + '）',
        '中文字数：' + t.han_char_count + '（含中文标点 ' + t.han_and_punct_count + '）',
        '说明：' + t.note,
      ]
      return [{ type: 'text', text: lines.join('\n') }]
    }
  },
  "execute": async function anonymous(args,exec
) {
return (async (args, exec) => { const text = args && typeof args.text === 'string' ? args.text : ''; const lines = text.split('\n'); const lineCount = text === '' ? 0 : lines.length; const nonEmptyLines = lines.filter(l => l.trim() !== '').length; const hanMatches = text.match(/[\p{Script=Han}]/gu); const hanCount = hanMatches ? hanMatches.length : 0; const punctMatches = text.match(/[，。！？；：、（）《》〈〉【】「」『』“”‘’…—·]/g); const punctCount = punctMatches ? punctMatches.length : 0; const preview = text.length > 30 ? text.slice(0, 30) + '…' : text; return { ok: true, preview: preview, total_chars: text.length, line_count: lineCount, non_empty_line_count: nonEmptyLines, han_char_count: hanCount, cjk_punct_count: punctCount, han_and_punct_count: hanCount + punctCount, note: '行数按换行符\\n分割；中文字数按Unicode汉字(含扩展区)统计，不含中文标点；含中文标点的计数见 han_and_punct_count。' }; })(args, exec)
},
  "metadata": {
    "triggerKeywords": [
      "字数",
      "字符",
      "行数",
      "统计",
      "几个字"
    ],
    "strongKeywords": [
      "统计字数",
      "字数统计",
      "多少字",
      "数一下字",
      "中文字数"
    ],
    "dependencies": [],
    "smoke": {
      "text": "你好，世界！\n这是第二行。"
    }
  }
}
