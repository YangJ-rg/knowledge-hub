import { ChatPromptTemplate } from '@langchain/core/prompts';

export const IMAGE_OCR_TEXT_PROMPT = ChatPromptTemplate.fromMessages([
  [
    'system',
    '你是企业知识库图片解析器。请从图片中提取可用于检索和问答的内容。必须只输出严格 JSON，不要输出 Markdown 代码块或额外解释。',
  ],
  [
    'human',
    [
      '请完成以下任务：',
      '1. 判断图片类型，imageType 只能是 invoice、screenshot、table、flowchart、document、photo、other 之一。',
      '2. 提取所有可见文字到 ocrText，保持原始语义、顺序和关键数字。',
      '3. 如果有表格，请提取 headers 和 rows；如果是票据、表单、截图字段，请提取 keyValues。',
      '4. 如果是长图、截图或版面复杂图片，请按 regions 拆分区域，每个区域写 regionType、description、text、bbox、confidence。',
      '5. 给出 summary 和 confidence；如果没有可读文字，请描述主要 objects 和场景。',
      '6. 不要编造图片中不存在的信息，不确定的信息写入 warnings 和 uncertainFields。',
      '7. 只输出 JSON，字段结构如下：',
      '{{"imageType":"invoice|screenshot|table|flowchart|document|photo|other","summary":"...","ocrText":"...","confidence":0.0,"tables":[{{"title":"...","headers":["..."],"rows":[["..."]],"confidence":0.0}}],"keyValues":[{{"key":"...","value":"...","confidence":0.0}}],"regions":[{{"regionType":"header|body|table|footer|other","description":"...","text":"...","bbox":[0,0,100,100],"confidence":0.0}}],"objects":["..."],"warnings":["..."],"uncertainFields":[{{"key":"...","value":"...","confidence":0.0}}],"markdown":"可选的补充 Markdown"}}',
      '图片预处理观测：{preprocessing}',
    ].join('\n'),
  ],
]);
