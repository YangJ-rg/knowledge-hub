import type { EntityManager } from 'typeorm';
import { CodeSyncService } from './code-sync.service';
import type { CodeSymbolEntity } from './entities/code-symbol.entity';

describe('CodeSyncService 前端事件关系', () => {
  it('为 Vue 组件建立渲染和 @click 到方法的关系', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const manager = {
      create: jest.fn((_entity, value) => value),
      insert: jest.fn(async (_entity, values) => {
        inserted.push(...values);
      }),
    } as unknown as EntityManager;
    const service = new CodeSyncService(
      manager,
      {} as never,
      {} as never,
      {} as never,
    );
    const component = codeSymbol({
      id: 'parent',
      relativePath: 'src/pages/Order.vue',
      name: 'Order',
      symbolKind: 'component',
      content: '<template><OrderBtn @click.stop="handleClick" /></template>',
    });
    const child = codeSymbol({
      id: 'child',
      relativePath: 'src/components/OrderBtn.vue',
      name: 'OrderBtn',
      symbolKind: 'component',
    });
    const handler = codeSymbol({
      id: 'handler',
      relativePath: 'src/pages/Order.vue',
      name: 'handleClick',
      symbolKind: 'function',
    });

    await (
      service as unknown as {
        saveInferredRelations: (
          entityManager: EntityManager,
          repositoryId: string,
          symbols: CodeSymbolEntity[],
        ) => Promise<void>;
      }
    ).saveInferredRelations(manager, 'repository-id', [
      component,
      child,
      handler,
    ]);

    expect(inserted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fromSymbolId: 'parent',
          toSymbolId: 'child',
          relationType: 'renders',
        }),
        expect.objectContaining({
          fromSymbolId: 'parent',
          toSymbolId: 'handler',
          relationType: 'event',
        }),
      ]),
    );
  });
});

function codeSymbol(
  overrides: Partial<CodeSymbolEntity> &
    Pick<CodeSymbolEntity, 'id' | 'relativePath' | 'name'>,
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
    content: '',
    imports: [],
    createdAt: new Date(),
    ...overrides,
  };
}
