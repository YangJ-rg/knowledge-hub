import { CodeGlossaryService } from './code-glossary.service';
import type { ParsedCodeSymbol } from './code.types';

describe('CodeGlossaryService', () => {
  const service = new CodeGlossaryService();

  it('根据语义规则构建电话和提单代码锚点', () => {
    const glossary = service.build([
      parsed({
        relativePath: 'src/components/TelCall/index.vue',
        name: 'handleCall',
        qualifiedName: 'TelCall.handleCall',
        content: 'const phone = callKefu(kFPhone);',
      }),
      parsed({
        relativePath: 'src/pages/order/SubmitOrder.vue',
        name: 'submitOrder',
        qualifiedName: 'SubmitOrder.submitOrder',
        content: 'return buildOrder(payload);',
      }),
    ]);

    expect(glossary.find((entry) => entry.term === '打电话')).toMatchObject({
      paths: ['src/components/TelCall/index.vue'],
      codeTerms: expect.arrayContaining(['telcall', 'tel', 'call', 'phone']),
    });
    expect(glossary.find((entry) => entry.term === '提单')).toMatchObject({
      codeTerms: expect.arrayContaining(['submitorder', 'order', 'buildorder']),
    });
  });

  it('不会把普通回调或非注释字符串直接加入业务词典', () => {
    const glossary = service.build([
      parsed({
        relativePath: 'src/runtime/callback.ts',
        name: 'callback',
        qualifiedName: 'callback',
        content: 'const order = list.sort(); callback(order);',
      }),
    ]);

    expect(glossary.find((entry) => entry.term === '打电话')).toBeUndefined();
    expect(glossary.find((entry) => entry.term === '提单')).toBeUndefined();
    expect(glossary.find((entry) => entry.term === 'order')).toBeUndefined();
  });

  it('保留明确中文注释并绑定到注释所在符号', () => {
    const glossary = service.build([
      parsed({
        relativePath: 'src/order/submit.ts',
        name: 'submitOrder',
        qualifiedName: 'OrderService.submitOrder',
        content: '/* 提交订单 */ return orderService.submit();',
      }),
    ]);

    expect(glossary.find((entry) => entry.term === '提交订单')).toMatchObject({
      paths: ['src/order/submit.ts'],
      symbolNames: ['OrderService.submitOrder'],
    });
  });
});

function parsed(
  overrides: Partial<ParsedCodeSymbol> &
    Pick<
      ParsedCodeSymbol,
      'relativePath' | 'name' | 'qualifiedName' | 'content'
    >,
): ParsedCodeSymbol {
  return {
    relativePath: overrides.relativePath,
    language: 'vue',
    symbolKind: 'function',
    name: overrides.name,
    qualifiedName: overrides.qualifiedName,
    startLine: 1,
    endLine: 10,
    signature: `${overrides.name}() {`,
    content: overrides.content,
    imports: [],
    ...overrides,
  };
}
