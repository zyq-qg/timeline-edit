import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../../src/core/store/store.ts';
import { eqProject, lineDiff, mergeProjects } from '../../src/core/merge/merge.ts';
import type { Project } from '../../src/core/model/types.ts';

function cloneProj(p: Project): Project {
  return JSON.parse(JSON.stringify(p)) as Project;
}

describe('unit-core (part 3): 三方结构合并与行级差异对比 (R-10.4)', () => {
  it('eqProject：忽略 updatedAt 与 viewState 浏览状态，仅比较实际内容与顺序', () => {
    const s = createStore();
    const ax = s.activePage().axes[0]!.id;
    const n1 = s.addNodeToAxis(ax)!;
    const n2 = s.addChild(n1)!;
    s.setField(n1, 'title', '甲');
    s.setField(n2, 'title', '甲子');

    const snapA = cloneProj(s.project);

    // 切换视图、连接线、折叠状态后，eqProject 仍应判为内容完全一致
    s.setView('horizontal');
    s.setConnector('straight');
    s.toggleCollapse(n1);
    const snapB = cloneProj(s.project);
    snapB.meta.updatedAt = '2099-01-01T00:00:00.000Z';
    assert.equal(eqProject(snapA, snapB), true);

    s.setField(n2, 'body', '多了一行');
    assert.equal(eqProject(snapA, s.project), false);
  });

  it('单边修改、单边新增与单边删除无改动节点均自动合并且零冲突', () => {
    const s = createStore();
    const ax = s.activePage().axes[0]!.id;
    const a = s.addNodeToAxis(ax)!;
    const b = s.addNodeToAxis(ax)!;
    s.setField(a, 'title', '节点A');
    s.setField(b, 'title', '节点B');
    const base = cloneProj(s.project);

    // 本地改了 A 的正文并删除了未改动的 B
    const localStore = createStore();
    localStore.load(base);
    localStore.setField(a, 'body', '本地正文');
    localStore.deleteNode(b);
    const local = cloneProj(localStore.project);

    // 草稿改了 A 的时刻并新增了节点 C
    const draftStore = createStore();
    draftStore.load(base);
    draftStore.setField(a, 'time', '10:30');
    const c = draftStore.addNodeToAxis(ax)!;
    draftStore.setField(c, 'title', '草稿新增C');
    const draft = cloneProj(draftStore.project);

    const res = mergeProjects(base, local, draft);
    assert.equal(res.conflicts.length, 0);
    assert.equal(res.project.nodes[a]?.body, '本地正文');
    assert.equal(res.project.nodes[a]?.time, '10:30');
    assert.equal(res.project.nodes[b], undefined, '单边删除未修改节点应自动生效');
    assert.equal(res.project.nodes[c]?.title, '草稿新增C');
  });

  it('四类冲突精确检测与 choices 解决：字段冲突、删祖先改后代冲突、跨容器位置冲突、同容器重排冲突', () => {
    const s = createStore();
    const p1 = s.activePage().id;
    const ax1 = s.activePage().axes[0]!.id;
    const ax2 = s.addAxis(p1, '副轴')!;

    const nField = s.addNodeToAxis(ax1)!;
    const nParent = s.addNodeToAxis(ax1)!;
    const nChild = s.addChild(nParent)!;
    const nMove = s.addNodeToAxis(ax1)!;

    // 用来测试同容器顺序冲突的 3 个子节点
    const o1 = s.addChild(nField)!;
    const o2 = s.addChild(nField)!;
    const o3 = s.addChild(nField)!;

    s.setField(nField, 'title', '基准标题');
    s.setField(nParent, 'title', '父');
    s.setField(nChild, 'title', '子');
    s.setField(nMove, 'title', '待移动');
    s.setField(o1, 'title', '一');
    s.setField(o2, 'title', '二');
    s.setField(o3, 'title', '三');

    const base = cloneProj(s.project);

    // 本地：改 nField 标题为「本地标题」，改 nChild 正文，把 nMove 移到 nField 下当子节点，把 [o1,o2,o3] 重排成 [o2,o1,o3]
    const lStore = createStore();
    lStore.load(base);
    lStore.setField(nField, 'title', '本地标题');
    lStore.setField(nChild, 'body', '本地修改了后代');
    lStore.moveNode(nMove, nField, 0);
    lStore.moveNode(o2, nField, 0); // 重排 nField.children
    const local = cloneProj(lStore.project);

    // 草稿：改 nField 标题为「草稿标题」，删除了祖先 nParent，把 nMove 移到副轴 ax2，把 nField.children 重排成 [o3,o2,o1]
    const dStore = createStore();
    dStore.load(base);
    dStore.setField(nField, 'title', '草稿标题');
    dStore.deleteNode(nParent);
    dStore.moveNode(nMove, ax2, 0);
    dStore.moveNode(o3, nField, 0);
    dStore.moveNode(o1, nField, 3);
    const draft = cloneProj(dStore.project);

    const preview = mergeProjects(base, local, draft);
    const conflictIds = preview.conflicts.map((c) => c.id);
    assert.ok(conflictIds.includes(`node:${nField}:title`), '应检出字段冲突');
    assert.ok(conflictIds.includes(`delete:node:${nParent}`), '删祖先改后代必须检出删改冲突');
    assert.ok(conflictIds.includes(`place:node:${nMove}`), '移到不同父容器应检出位置冲突');
    assert.ok(conflictIds.includes(`order:node:${nField}:children`), '同容器双边不同重排应检出顺序冲突');

    // 按用户逐项选择解决全部冲突
    const resolved = mergeProjects(base, local, draft, {
      [`node:${nField}:title`]: 'draft',
      [`delete:node:${nParent}`]: 'local', // 保留本地被修改过的子树
      [`place:node:${nMove}`]: 'draft',    // 采用草稿移到副轴 ax2
      [`order:node:${nField}:children`]: 'local',
    });

    assert.equal(resolved.project.nodes[nField]?.title, '草稿标题');
    assert.equal(resolved.project.nodes[nChild]?.body, '本地修改了后代');
    assert.ok(
      resolved.project.pages[0]?.axes.find((a) => a.id === ax2)?.nodes.includes(nMove),
      'nMove 应落在副轴 ax2 上'
    );
  });

  it('lineDiff：基于 Myers diffLines 输出精确的增删行', () => {
    const rows = lineDiff('第一行\n旧的第二行\n第三行', '第一行\n新的第二行\n第三行');
    assert.ok(rows.some((r) => r.type === 'same' && r.text.includes('第一行')));
    assert.ok(rows.some((r) => r.type === 'del' && r.text.includes('旧的第二行')));
    assert.ok(rows.some((r) => r.type === 'add' && r.text.includes('新的第二行')));
  });
});
