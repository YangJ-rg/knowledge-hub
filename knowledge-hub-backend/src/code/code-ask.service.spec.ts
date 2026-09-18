import type { EntityManager } from 'typeorm';
import { CodeAskService } from './code-ask.service';
import { CodeSymbolEntity } from './entities/code-symbol.entity';

describe('CodeAskService', () => {
  it('提单页 VIP 提示条问题返回项目内全部相关证据', async () => {
    const symbols = [
      symbol({
        id: 'buy-order-vip-entry',
        relativePath: 'src/pages/buyOrderB/components/common/BottomBtn.vue',
        name: 'isShowVipEntry',
        content:
          'if (!this.isVipEntryEnabled) return false; if (this.isVipUser) return false; return this.vipAllowCityIds.includes(cityId);',
      }),
      symbol({
        id: 'other-page-vip-entry',
        relativePath: 'src/pages/serviceDetail/components/VipEntry.vue',
        name: 'isShowVipEntry',
        content: 'return this.isVip && this.isShowVipCity;',
      }),
      symbol({
        id: 'vip-api',
        relativePath: 'src/service/url.js',
        name: 'GET_DAOJIA_VIPINFO',
        content:
          "export const GET_DAOJIA_VIPINFO = '/mapi/v1/daojia_vip/getVipInfo';",
      }),
    ];
    const em = {
      find: jest.fn().mockResolvedValue(symbols),
    } as unknown as EntityManager;
    const service = new CodeAskService(
      em,
      {} as never,
      {} as never,
      {} as never,
    );
    const searchable = service as unknown as {
      searchSymbols(
        repositoryId: string,
        query: string,
        glossary?: Array<{ term: string; codeTerms: string[] }>,
      ): Promise<{
        symbols: CodeSymbolEntity[];
        diagnostics: { terms: string[] };
      }>;
    };

    const result = await searchable.searchSymbols(
      'repository-id',
      '精选C端项目中提单页的VIP提示条展示逻辑是什么？',
    );

    expect(result.symbols.map((item) => item.id)).toEqual([
      'buy-order-vip-entry',
      'other-page-vip-entry',
    ]);
    expect(result.diagnostics.terms).toEqual(
      expect.arrayContaining(['buyorder', 'bottomvipbtn', 'vipentry']),
    );
  });

  it('使用同步时生成的仓库词典把“打电话”扩展为电话代码锚点', async () => {
    const em = {
      find: jest.fn().mockResolvedValue([
        symbol({
          id: 'phone-entry',
          relativePath: 'src/components/TelCall/index.vue',
          name: 'handleCall',
          content:
            'const phone = callKefu(kFPhone); window.location.href = `tel:${phone}`;',
        }),
        symbol({
          id: 'mini-program-runtime',
          relativePath: 'src/utils/runtime.js',
          name: 'isInWeapp',
          content: 'return mpVersion === 6;',
        }),
      ]),
    } as unknown as EntityManager;
    const service = new CodeAskService(
      em,
      {} as never,
      {} as never,
      {} as never,
    );
    const searchable = service as unknown as {
      searchSymbols(
        repositoryId: string,
        query: string,
        glossary?: Array<{ term: string; codeTerms: string[] }>,
      ): Promise<{
        symbols: CodeSymbolEntity[];
        diagnostics: { terms: string[] };
      }>;
    };

    const result = await searchable.searchSymbols(
      'repository-id',
      '精选C端项目里有没有打电话的场景？',
      [
        {
          term: '打电话',
          codeTerms: ['tel', 'phone', 'call', 'callkefu'],
        },
      ],
    );

    expect(result.symbols.map((item) => item.id)).toEqual([
      'phone-entry',
      'mini-program-runtime',
    ]);
    expect(result.diagnostics.terms).toEqual(
      expect.arrayContaining(['tel', 'phone', 'call', 'callkefu']),
    );
  });

  it('联系客服按钮问题返回相关页面证据而不是按分数截断', async () => {
    const symbols = [
      symbol({
        id: 'order-contact',
        relativePath: 'src/components/OrderBtnTousu/index.vue',
        name: 'handleClick',
        content:
          "目前对应按钮文案只有「联系客服」; const { listAndDetailContactCustom = false } = await getIMEnterSwitch(); if (customAppPhone) window.location.href = `tel:${customAppPhone}`; if (listAndDetailContactCustom) hrefPage(IM_PATH); this.$emit('tousuClick');",
      }),
      symbol({
        id: 'payment-redirect',
        relativePath: 'src/pages/buyOrderB/store/utils/paymentSkip.js',
        name: 'paymentSkip',
        content: 'return redirectToPaySuccess();',
      }),
    ];
    const em = {
      find: jest.fn().mockResolvedValue(symbols),
    } as unknown as EntityManager;
    const service = new CodeAskService(
      em,
      {} as never,
      {} as never,
      {} as never,
    );
    const searchable = service as unknown as {
      searchSymbols(
        repositoryId: string,
        query: string,
        glossary?: Array<{ term: string; codeTerms: string[] }>,
      ): Promise<{
        symbols: CodeSymbolEntity[];
        diagnostics: { terms: string[] };
      }>;
    };

    const result = await searchable.searchSymbols(
      'repository-id',
      '精选C端页面中的订单详情页的联系客服按钮的点击逻辑是什么？',
    );

    expect(result.symbols.map((item) => item.id)).toEqual([
      'order-contact',
      'payment-redirect',
    ]);
    expect(result.diagnostics.terms).toEqual(
      expect.arrayContaining(['orderbtntousu', 'handleclick', 'orderdetail']),
    );
    expect(result.diagnostics.terms).not.toContain('payment');
  });

  it('代码标识计数问题跨文件保留引用并计算唯一源码位置', async () => {
    const symbols = [
      symbol({
        id: 'phone-a',
        relativePath: 'src/pages/goodsList/ServiceEntry.vue',
        name: 'initAppPhone',
        startLine: 10,
        content: 'const outAppPhone = config.outAppPhone;\nreturn outAppPhone;',
      }),
      symbol({
        id: 'phone-b',
        relativePath: 'src/components/OrderBtnTousu/index.vue',
        name: 'handleClick',
        startLine: 20,
        content:
          'const { outAppPhone = "" } = phoneConfig;\nreturn outAppPhone;',
      }),
      symbol({
        id: 'unrelated',
        relativePath: 'src/payment/paymentSkip.js',
        name: 'paymentSkip',
        content: 'return redirect();',
      }),
    ];
    const em = {
      find: jest.fn().mockResolvedValue(symbols),
    } as unknown as EntityManager;
    const service = new CodeAskService(
      em,
      {} as never,
      {} as never,
      {} as never,
    );
    const searchable = service as unknown as {
      searchSymbols(
        repositoryId: string,
        query: string,
      ): Promise<{
        symbols: CodeSymbolEntity[];
        diagnostics: {
          countQuery: boolean;
          exactOccurrenceCount: number;
          exactFileCount: number;
        };
      }>;
    };

    const result = await searchable.searchSymbols(
      'repository-id',
      '精选C端页面中有几处涉及outAppPhone？',
    );

    expect(result.symbols.map((item) => item.id)).toEqual([
      'phone-b',
      'phone-a',
    ]);
    expect(result.diagnostics.countQuery).toBe(true);
    expect(result.diagnostics.exactOccurrenceCount).toBe(5);
    expect(result.diagnostics.exactFileCount).toBe(2);
  });

  it('精选 C 端客服电话问题会命中电话锚点下的全部接入符号', async () => {
    const em = {
      find: jest.fn().mockResolvedValue([
        symbol({
          id: 'call-kefu',
          relativePath: 'src/pages/jingxuan/CustomerService.vue',
          name: 'handleClick',
          content: 'const phone = customerPhone; callKefu(phone);',
        }),
        symbol({
          id: 'tel-entry',
          relativePath: 'src/components/CustomerServiceEntry.vue',
          name: 'open',
          content: 'window.location.href = `tel:${phone}`;',
        }),
        symbol({
          id: 'unrelated',
          relativePath: 'src/payment/paymentSkip.js',
          name: 'paymentSkip',
          content: 'return redirectToPaySuccess();',
        }),
      ]),
    } as unknown as EntityManager;
    const service = new CodeAskService(
      em,
      {} as never,
      {} as never,
      {} as never,
    );
    const searchable = service as unknown as {
      searchSymbols(
        repositoryId: string,
        query: string,
      ): Promise<{ symbols: CodeSymbolEntity[] }>;
    };

    const result = await searchable.searchSymbols(
      'repository-id',
      '精选C端页面有几处拨打客服电话的接入呢？',
    );

    expect(result.symbols.map((item) => item.id)).toEqual([
      'tel-entry',
      'call-kefu',
    ]);
  });
});

function symbol(
  overrides: Partial<CodeSymbolEntity> &
    Pick<CodeSymbolEntity, 'id' | 'relativePath' | 'name' | 'content'>,
): CodeSymbolEntity {
  return {
    id: overrides.id,
    repositoryId: 'repository-id',
    relativePath: overrides.relativePath,
    language: 'vue',
    symbolKind: 'function',
    name: overrides.name,
    qualifiedName: overrides.name,
    startLine: 1,
    endLine: 10,
    signature: `${overrides.name}() {`,
    content: overrides.content,
    imports: [],
    createdAt: new Date(),
    ...overrides,
  };
}
