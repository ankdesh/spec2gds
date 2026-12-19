import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

function plugin() {
  let definition: any, tracker: any;
  const slots = new Map<string, any>();
  const React = { Fragment: 'fragment', createElement: (type: any, props: any, ...children: any[]) => ({ type, props: props || {}, children: children.flat(Infinity) }),
    useState: (initial: any) => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect() {} };
  vm.runInNewContext(readFileSync(new URL('../client/index.js', import.meta.url), 'utf8'), {
    window: { __ModuleLoader__: { load(value: any) { definition = value; } } },
    document: { createElement: () => ({ dataset: {} }), head: { appendChild() {} }, documentElement: { dataset: {} } },
    URL, URLSearchParams, location: { search: '', hash: '' }, queueMicrotask() {},
  });
  definition.factory(() => React).apply({ uiSession: { registerNewSessionHandler() {} }, uiConversation: { events: { register(value: any) { tracker = value; } } },
    slots: { inject: (_name: string, register: any) => register(), register: (options: any, component: any) => slots.set(`${options.name}:${options.key || options.id || ''}`, { options, component }) } });
  const render = (node: any): any => {
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return render(node.type(node.props));
    return { ...node, children: node.children.map(render) };
  };
  return { slots, tracker, render };
}
const nodes = (tree: any, predicate: (node: any) => boolean): any[] => typeof tree !== 'object' || tree === null ? [] : [...(predicate(tree) ? [tree] : []), ...(tree.children || []).flatMap((child: any) => nodes(child, predicate))];
const content = (tree: any): string => tree === null || tree === undefined || typeof tree === 'boolean' ? '' : typeof tree !== 'object' ? String(tree) : tree.children.map(content).join('');

function reviewTree(fixture: ReturnType<typeof plugin>, change: any) {
  const tail = fixture.slots.get('conversation.chat.turnTail:spec2gds-proposal-review');
  return fixture.render(tail.component({ matched: { review: { proposalId: 'proposal', state: 'ready', domain: 'spec', artifact: { title: 'Adder' },
    presentation: { previewAvailable: true, summary: 'Update the adder.', groups: [{ label: 'Adder', changes: [change] }] } } } }));
}

test('product slots suppress prompt/context rows and replace raw product tool payloads', () => {
  const f = plugin();
  const approvals = f.slots.get('conversation.input.dock:proposal-approvals');
  assert.equal(approvals.options.order, 12);
  assert.equal(approvals.component({ sessionId: 'conversation' }).type.name, 'ProposalApprovalDock');
  const proposalTail = f.slots.get('conversation.chat.turnTail:spec2gds-proposal-review');
  assert.equal(proposalTail.options.id, 'spec2gds-proposal-review');
  assert.equal(f.render(proposalTail.component({ sessionId: 'empty-conversation' })), null);
  for (const key of ['system-prompt', 'context']) {
    const entry = f.slots.get(`conversation.chat.node:${key}`);assert.equal(entry.options.priority, -100);assert.equal(entry.component({ node: { data: 'private prompt' } }), null);
  }
  const row = f.slots.get('tool.call.toolview:structured_output').component({ toolName: 'structured_output', block: { kind: 'tool-result', content: [{ type: 'text', text: '{"private":"payload"}' }] } });
  assert.equal(content(row), 'Content prepared');assert.ok(!content(row).includes('payload'));
});

test('paired text rows preserve every source line and align added/deleted lines', () => {
  const f = plugin();
  const tree = reviewTree(f, { id: 'code', label: 'SystemVerilog', kind: 'code', change: 'changed', beforeAvailable: true, afterAvailable: true,
    before: 'first\nsecond\nremoved\nlast', after: 'first\ninserted\nsecond\nlast' });
  const lines = nodes(tree, node => node.props.className?.includes('s2g-text-line'));
  const left = lines.filter((_, index) => index % 2 === 0), right = lines.filter((_, index) => index % 2 === 1);
  const source = (side: any[]) => side.filter(line => content(line.children[0])).map(line => content(line.children[1])).join('\n');
  assert.equal(source(left), 'first\nsecond\nremoved\nlast');assert.equal(source(right), 'first\ninserted\nsecond\nlast');
  assert.ok(lines.some(line => line.props.className.includes('s2g-line--after')));assert.ok(lines.some(line => line.props.className.includes('s2g-line--before')));
  assert.equal(nodes(tree, node => node.type === 'details').length, 0);assert.equal(nodes(tree, node => node.type === 'pre').length, 0);
});

test('nested unknown values, false, zero, and removals render readable before/after values', () => {
  const f = plugin();
  const tree = reviewTree(f, { id: 'field', label: 'Custom field', kind: 'value', change: 'removed', beforeAvailable: true, afterAvailable: true,
    before: { enabled: false, depth: 0, modes: ['A', 'B'] }, after: null });
  assert.match(content(tree), /FieldBeforeAfter/);assert.match(content(tree), /EnabledNoDepth0ModesAB/);assert.match(content(tree), /Not present/);
  assert.ok(!content(tree).includes('{'));assert.match(content(tree), /Removed/);
});

test('range comparisons use the Spec Editor bounds format', () => {
  const f = plugin();
  const tree = reviewTree(f, { id: 'width', label: 'Port a range', kind: 'value', change: 'changed', beforeAvailable: true, afterAvailable: true,
    before: '[3:0]', after: '[7:0]' });
  assert.match(content(tree), /3:0/);assert.match(content(tree), /7:0/);assert.ok(!content(tree).includes("bits"));
});

test('recorded flow tool results attach progress to their exact conversation turn', () => {
  const f = plugin(), tracker = f.tracker;
  let state = tracker.start({}, { event: { type: 'turn/start', data: { turn: 7 } } });
  state = tracker.update({ state }, { event: { type: 'tool/call', data: { name: 'flow_edit_spec', callId: 'call' } } });
  state = tracker.update({ state }, { event: { type: 'tool/result', seq: 20, data: { message: { source: { callId: 'call' }, content: [{ content: [{ type: 'text', text: '{"execution_id":"exact-flow"}' }] }] } } } });
  const location = tracker.buildLocationData({ state }, 'turn', null);
  const tail = f.slots.get('conversation.chat.turnTail:spec2gds-proposal-review');
  const matched = tail.options.select({ seq: 21, turn: { data: { get: () => location.value } } });
  assert.equal(matched.flowExecutionId, 'exact-flow');assert.equal(tail.component({ matched, sessionId: 'exact-conversation' }).props.sessionId, 'exact-conversation');
  assert.equal(tail.options.select({ seq: 19, turn: { data: { get: () => location.value } } }), null);
});

test('older inline reviews load the current read-only presentation from their stored identities', () => {
  const f = plugin(), tail = f.slots.get('conversation.chat.turnTail:spec2gds-proposal-review');
  const element = tail.component({ sessionId: 'conversation', matched: { callId: 'call', review: { proposalId: 'older-proposal', domain: 'spec' } } });
  const node = element.type(element.props);
  assert.equal(node.type.name, 'StoredReviewCard');assert.equal(node.props.reference.proposalId, 'older-proposal');assert.equal(node.props.reference.sessionId, 'conversation');
  assert.ok(f.slots.has('tool.call.toolview:prepare_spec_proposal'));
});

test('architecture information relocates distinct settings without a Configuration section', () => {
  const source = readFileSync(new URL('../client/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('  function architectureInformation('), end = source.indexOf('  function ArchitectureReviewCard(', start);
  const project = vm.runInNewContext(source.slice(start, end) + '\narchitectureInformation', { record: (value: any) => value || {} });
  const information = project({ components: [{ name: 'cla_4bit' }], interfaces: [{ component: 'cla_4bit', parameters: [], ports: [{ name: 'a', direction: 'in', range: '4:1', description: 'Operand' }] }], clocks_resets: [],
    concrete_configuration: { module_name: 'cla_4bit', logic: 'combinational', a: { range: '[4:1]', width: 4, purpose: 'Operand' }, internal_signals: { p: { expression: 'a ^ b' } }, parameters: { unique_setting: 3 } } });
  assert.equal(information.behavior.module_name, undefined);
  assert.equal(information.behavior.logic, 'combinational');
  assert.equal(information.behavior.internal_signals.p.expression, 'a ^ b');
  assert.equal(information.behavior.parameters.unique_setting, 3);
  assert.equal(information.interfaces[0].ports[0].details.range, undefined);
  assert.equal(information.interfaces[0].ports[0].details.width, undefined);
});

test('circuit diff renders added components and an empty-state message when no instances exist', () => {
  const f = plugin();
  const tail = f.slots.get('conversation.chat.turnTail:spec2gds-proposal-review');
  const tree = f.render(tail.component({ matched: { review: {
    proposalId: 'proposal', state: 'ready', domain: 'circuit', artifact: { title: 'Add component' },
    presentation: { previewAvailable: true, summary: 'Add asd.', groups: [] },
    preview: {
      base_document: { components: [], design: { instances: [], boundary_terminals: [], nets: [] } },
      candidate: { components: [{ id: 'asd', label: 'asd', terminals: [] }], design: { instances: [], boundary_terminals: [], nets: [] } },
      diff: { added: [{ kind: 'component', id: 'asd' }], removed: [], changed: [], connections_changed: [] },
    },
  } } }));
  const svgs = nodes(tree, node => node.type === 'svg');
  assert.equal(svgs.length, 2);
  assert.match(content(svgs[0]), /No circuit elements/);
  assert.match(content(svgs[1]), /Componentasd/);
  assert.equal(nodes(svgs[1], node => node.type === 'rect')[0].props.stroke, '#d97706');
});

test('circuit diff keeps component visibility consistent across panes and connects boundary ports', () => {
  const f = plugin();
  const tail = f.slots.get('conversation.chat.turnTail:spec2gds-proposal-review');
  const tree = f.render(tail.component({ matched: { review: {
    proposalId: 'proposal', state: 'ready', domain: 'circuit', artifact: { title: 'Add instance and port' },
    presentation: { previewAvailable: true, summary: 'Wire port.', groups: [] },
    preview: {
      base_document: { components: [{ id: 'c1', label: 'Adder', terminals: [] }], design: { instances: [], boundary_terminals: [], nets: [] } },
      candidate: {
        components: [{ id: 'c1', label: 'Adder', terminals: [] }],
        design: {
          instances: [{ id: 'u1', label: 'U1' }],
          boundary_terminals: [{ id: 'p1', label: 'Out' }],
          nets: [{ id: 'n1', label: 'net', endpoints: [{ kind: 'boundary', terminal_id: 'p1' }, { kind: 'instance', instance_id: 'u1' }] }],
        },
      },
      diff: { added: [{ kind: 'instance', id: 'u1' }, { kind: 'boundary_terminal', id: 'p1' }], removed: [], changed: [], connections_changed: ['n1'] },
    },
  } } }));
  const svgs = nodes(tree, node => node.type === 'svg');
  assert.equal(svgs.length, 2);
  assert.match(content(svgs[0]), /No circuit elements/);
  assert.match(content(svgs[1]), /PortOut/);
  assert.match(content(svgs[1]), /U1/);
  assert.doesNotMatch(content(svgs[1]), /ComponentAdder/);
  assert.equal(nodes(svgs[1], node => node.type === 'line').length, 1);
});
