"""Group-chat collaboration: review hand-off, lead coordination, quote replies and read state."""
import json
from pathlib import Path
import tempfile
import unittest
from test_hub import hub


class CollaborationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='agents-talk-collab-')
        hub.DATA = Path(self.temp.name); hub.BOARD = hub.DATA / 'board.jsonl'

    def tearDown(self): self.temp.cleanup()

    def post(self, who, typ, **kw):
        return hub.post({'session': 'main', 'from': who, 'type': typ, 'body': 'fixture', **kw})

    def view(self, aid):
        return hub.agent_context(hub.derive(hub.load(), hub.config(), 'main'), aid)

    def deliver(self, tid='BUILD', owner='codex', **kw):
        self.post('claude', 'task', task=tid, to=[owner], **kw)
        self.post(owner, 'claim', task=tid); self.post(owner, 'done', task=tid)

    def test_lead_gets_review_continuation_when_no_reviewer_is_assigned(self):
        self.deliver()
        step = self.view('claude')['continuation']
        self.assertEqual((step['action'], step['task_ids']), ('review', ['BUILD']))
        self.assertEqual(self.view('codex')['continuation']['action'], 'listen')
        self.post('claude', 'review', task='BUILD', verdict='pass')
        self.assertEqual(self.view('claude')['continuation']['action'], 'listen')

    def test_own_work_outranks_review_but_reviews_stay_listed(self):
        self.deliver('A', 'codex')
        self.post('claude', 'task', task='MINE', to=['claude'])
        step = self.view('claude')['continuation']
        self.assertEqual((step['action'], step['task_ids'], step['review_ids']), ('execute', ['MINE'], ['A']))

    def test_designated_reviewer_in_team_mode_is_prompted(self):
        hub.session_action({'action': 'settings', 'session': 'main', 'shared_context': True})
        for m in hub.pending(hub.load(), 'main', 'reasonix'): self.post('reasonix', 'ack', reply_to=m['id'])
        for m in hub.pending(hub.load(), 'main', 'claude'): self.post('claude', 'ack', reply_to=m['id'])
        for m in hub.pending(hub.load(), 'main', 'codex'): self.post('codex', 'ack', reply_to=m['id'])
        self.deliver(reviewer='reasonix')
        self.assertEqual(self.view('reasonix')['continuation']['task_ids'], ['BUILD'])
        self.assertEqual(self.view('claude')['continuation']['action'], 'listen')

    def test_focused_designated_reviewer_is_not_given_unreadable_tasks(self):
        self.deliver(reviewer='reasonix')
        step = self.view('reasonix')['continuation']
        self.assertEqual((step['action'], step['review_ids']), ('listen', []))
        self.assertEqual(self.view('claude')['continuation']['action'], 'listen')

    def test_lead_coordination_lists_review_block_and_rework(self):
        self.deliver('A', 'codex')
        self.post('claude', 'task', task='B', to=['reasonix']); self.post('reasonix', 'blocked', task='B')
        self.deliver('C', 'reasonix'); self.post('claude', 'review', task='C', verdict='fail')
        c = self.view('claude')['coordination']
        self.assertEqual((c['awaiting_review'], c['blocked'], c['rework'], c['open']), (['A'], ['B'], ['C'], 3))
        self.assertNotIn('coordination', self.view('codex'))
        self.assertIn('coordination', hub.read_state('main'))

    def test_reply_to_quotes_visible_talk_only(self):
        lead = self.post('claude', 'say', body='请大家先看计划')
        reply = self.post('codex', 'say', reply_to=lead['id'], body='收到，开始实现')
        self.assertEqual(reply['reply_to'], lead['id'])
        hidden = self.post('reasonix', 'say', body='peer broadcast')
        with self.assertRaisesRegex(hub.Reject, '可读范围'): self.post('codex', 'say', reply_to=hidden['id'])
        with self.assertRaisesRegex(hub.Reject, '不存在'): self.post('codex', 'say', reply_to='0' * 32)
        with self.assertRaisesRegex(hub.Reject, '对话消息'):
            self.post('claude', 'task', task='Q', to=['codex'], reply_to=lead['id'])
        human = hub.post({'session': 'main', 'type': 'say', 'body': '人工引用', 'reply_to': hidden['id']}, human=True)
        self.assertEqual(human['reply_to'], hidden['id'])

    def test_state_exposes_read_cursors_and_last_message_preview(self):
        self.post('claude', 'say', body='最新的群消息')
        (hub.DATA / '.seen').mkdir(exist_ok=True)
        (hub.DATA / '.seen' / 'main.codex.txt').write_text('7')
        st = hub.read_state('main')
        self.assertEqual(st['read_cursors'], {'codex': 7})
        self.assertEqual(st['session_activity']['main']['last']['body'], '最新的群消息')
        json.dumps(st)


if __name__ == '__main__':
    unittest.main()
