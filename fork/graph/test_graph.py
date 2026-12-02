import contextlib
import hashlib
import io
import json
import os
import shutil
import tempfile
import unittest

import graph

PAGES = [
    {'id': 'p1', 'date': '2020-01-01', 'visibility': 'timeline', 'text': 'Moved to the blue house with Ann.',
     'clean': 'Moved to the blue house with Ann.'},
    {'id': 'p2', 'date': '2021-03-04', 'visibility': 'timeline', 'text': 'Ann and Bo [crossed out] visited.',
     'clean': 'Ann and Bo visited.'},
    {'id': 'p3', 'date': '2019-01-01', 'visibility': 'timeline', 'text': 'Nothing much today.',
     'clean': 'Nothing much today.'},
]


def digest(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


class CliTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.store = os.path.join(self.dir, 'graph.sqlite')
        self.pages = os.path.join(self.dir, 'pages.jsonl')
        self.write_pages(PAGES)
        self.assertEqual(self.run_cli('init', '--store', self.store)[0], 0)

    def tearDown(self):
        shutil.rmtree(self.dir)

    def write_pages(self, pages):
        with open(self.pages, 'w') as f:
            for p in pages:
                f.write(json.dumps(p) + '\n')

    def run_cli(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                code = graph.main(list(argv))
            except SystemExit as e:
                code = e.code if isinstance(e.code, int) else 1
                err.write(str(e.code))
        return code, out.getvalue(), err.getvalue()

    def json_of(self, *argv):
        code, out, err = self.run_cli(*argv)
        self.assertEqual(code, 0, err)
        return json.loads(out)

    def records_file(self, recs):
        path = os.path.join(self.dir, 'records-%d.jsonl' % len(os.listdir(self.dir)))
        with open(path, 'w') as f:
            for r in recs:
                f.write(json.dumps(r) + '\n')
        return path

    def rec(self, pages, entities=(), relations=()):
        def page(p):
            x = next(x for x in PAGES if x['id'] == p)
            return {'id': p, 'text_sha256': digest(x['text']), 'date': x['date']}
        return {'pages': [page(p) for p in pages], 'reader': 'test', 'entities': list(entities),
                'relations': list(relations)}

    def test_reader_input_gives_text_fingerprint_and_roster(self):
        got = self.json_of('reader-input', '--store', self.store, '--pages', self.pages, 'p2')
        (page,) = got['pages']
        self.assertEqual((page['id'], page['date'], page['text'], page['text_sha256']),
                         ('p2', '2021-03-04', PAGES[1]['text'], digest(PAGES[1]['text'])))
        self.assertEqual([r['name'] for r in got['roster']], ['the author'])

    def test_ingest_then_query(self):
        path = self.records_file([
            self.rec(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'},
                              {'ref': 'h', 'type': 'place', 'name': 'the blue house', 'kind': 'home'}],
                     [{'from': 'author', 'to': 'h', 'type': 'moved-in', 'start': '2020-01'},
                      {'from': 'a', 'to': 'h', 'type': 'lives-in'}]),
        ])
        code, out, err = self.run_cli('ingest', '--store', self.store, '--pages', self.pages, path)
        self.assertEqual(code, 0, err)
        self.assertIn('stored 1', out)
        ann = self.json_of('entity', '--store', self.store, 'Ann')
        self.assertEqual([r['other_name'] for r in ann['relations']], ['the blue house'])
        steps = self.json_of('path', '--store', self.store, 'Ann', '1')
        self.assertEqual([s['type'] for s in steps], ['lives-in', 'moved-in'])
        ents = self.json_of('entities', '--store', self.store, '--type', 'place')
        self.assertEqual([e['name'] for e in ents], ['the blue house'])
        tl = self.json_of('timeline', '--store', self.store, 'the blue house')
        self.assertEqual([t['kind'] for t in tl], ['relation-start', 'mention'])

    def test_bad_record_reported_others_stored(self):
        good = self.rec(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}])
        bad = self.rec(['p2'], [{'ref': 'a', 'type': 'robot', 'name': 'Bo'}])
        stale = self.rec(['p3'])
        stale['pages'][0]['text_sha256'] = '0' * 64
        code, out, err = self.run_cli('ingest', '--store', self.store, '--pages', self.pages,
                                      self.records_file([good, bad, stale]))
        self.assertEqual(code, 1)
        self.assertIn('stored 1', out)
        self.assertIn('line 2', err)
        self.assertIn('unknown type', err)
        self.assertIn('line 3', err)
        self.assertIn('changed since', err)
        self.assertNotIn('Bo', err)                       # names are not echoed
        code, _, err = self.run_cli('entity', '--store', self.store, 'Zelda Quux')
        self.assertNotEqual(code, 0)
        self.assertNotIn('Zelda', err)

    def test_stale_counts_and_list(self):
        self.run_cli('ingest', '--store', self.store, '--pages', self.pages, self.records_file([self.rec(['p1'])]))
        changed = [dict(PAGES[0], text='Edited.'), PAGES[1], PAGES[2]]
        self.write_pages(changed)
        got = self.json_of('stale', '--store', self.store, '--pages', self.pages)
        self.assertEqual(got, {'unread': 2, 'changed': 1, 'redated': 0, 'gone': 0, 'units': 1})
        got = self.json_of('stale', '--store', self.store, '--pages', self.pages, '--list')
        self.assertEqual((got['unread'], got['units'], got['unit_pages']), (['p2', 'p3'], ['p1'], {'p1': ['p1']}))
        self.assertEqual(self.json_of('unit', '--store', self.store, 'p1')['pages'][0]['id'], 'p1')

    def test_prune_needs_the_gone_count(self):
        self.run_cli('ingest', '--store', self.store, '--pages', self.pages, self.records_file([self.rec(['p1'])]))
        self.write_pages([])
        code, _, err = self.run_cli('prune', '--store', self.store, '--pages', self.pages, '--confirm-gone', '1')
        self.assertNotEqual(code, 0)
        self.assertIn('incomplete copy', err)
        code, _, err = self.run_cli('prune', '--store', self.store, '--pages', self.pages, '--confirm-gone', '0',
                                    '--allow-large')
        self.assertNotEqual(code, 0)
        self.assertIn('1 read pages are gone', err)
        got = self.json_of('prune', '--store', self.store, '--pages', self.pages, '--confirm-gone', '1',
                           '--allow-large')
        self.assertEqual(got['removed_units'], ['p1'])

    def test_ambiguous_name_lists_candidates(self):
        self.run_cli('ingest', '--store', self.store, '--pages', self.pages, self.records_file([
            self.rec(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}]),
            self.rec(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}])]))
        code, out, err = self.run_cli('entity', '--store', self.store, 'Ann')
        self.assertEqual(code, 2)
        self.assertEqual(len(json.loads(out)['candidates']), 2)

    def test_page_and_search(self):
        code, out, _ = self.run_cli('page', '--pages', self.pages, 'p2')
        self.assertEqual((code, json.loads(out)['text']), (0, PAGES[1]['text']))
        hits = self.json_of('search', '--pages', self.pages, 'blue house')
        self.assertEqual(hits[0]['page'], 'p1')

    def test_context_bundles_facts_and_page_text(self):
        self.run_cli('ingest', '--store', self.store, '--pages', self.pages, self.records_file([
            self.rec(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}]),
        ]))
        ann = self.json_of('entities', '--store', self.store, '--name', 'Ann')[0]['id']
        self.run_cli('ingest', '--store', self.store, '--pages', self.pages, self.records_file([
            self.rec(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'match': ann}]),
        ]))
        got = self.json_of('context', '--store', self.store, '--pages', self.pages, 'Ann', '--max-pages', '1')
        self.assertEqual(got['entity']['name'], 'Ann')
        self.assertEqual([p['id'] for p in got['texts']], ['p1'])
        self.assertEqual(got['texts_left_out'], 1)
        self.write_pages([dict(PAGES[0], text='Edited.'), PAGES[1], PAGES[2]])
        got = self.json_of('context', '--store', self.store, '--pages', self.pages, 'Ann')
        self.assertEqual([(t['id'], t['changed_since_read']) for t in got['texts']], [('p1', True), ('p2', False)])

    def test_out_file_is_private_and_refused_in_repo(self):
        out = os.path.join(self.dir, 'in.json')
        code, stdout, err = self.run_cli('reader-input', '--store', self.store, '--pages', self.pages, 'p1',
                                         '--out', out)
        self.assertEqual((code, stdout), (0, ''), err)
        self.assertEqual(os.stat(out).st_mode & 0o777, 0o600)
        inside = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'in.json')
        code, _, err = self.run_cli('page', '--pages', self.pages, 'p1', '--out', inside)
        self.assertNotEqual(code, 0)
        self.assertFalse(os.path.exists(inside))
        for target in (out, self.pages, self.store):              # never over an existing file or an input
            before = os.path.getsize(target)
            code, _, _ = self.run_cli('context', '--store', self.store, '--pages', self.pages, '1', '--out', target)
            self.assertNotEqual(code, 0)
            self.assertEqual(os.path.getsize(target), before)

    def test_stdout_redirected_into_repo_refused(self):
        import subprocess
        import sys
        here = os.path.dirname(os.path.abspath(__file__))
        inside = os.path.join(here, 'leak-test-%d-%s.json' % (os.getpid(), os.path.basename(self.dir)))
        self.assertFalse(os.path.exists(inside))
        try:
            with open(inside, 'w') as f:
                r = subprocess.run([sys.executable, 'graph.py', 'page', '--pages', self.pages, 'p1'], cwd=here,
                                   stdout=f, stderr=subprocess.PIPE)
            self.assertNotEqual(r.returncode, 0)
            self.assertEqual(os.path.getsize(inside), 0)
            outside = os.path.join(self.dir, 'ok.json')
            with open(outside, 'w') as f:
                r = subprocess.run([sys.executable, 'graph.py', 'page', '--pages', self.pages, 'p1'], cwd=here,
                                   stdout=f, stderr=subprocess.PIPE)
            self.assertEqual(r.returncode, 0, r.stderr)
        finally:
            if os.path.exists(inside):
                os.remove(inside)

    def test_merge_command(self):
        self.run_cli('ingest', '--store', self.store, '--pages', self.pages, self.records_file([
            self.rec(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'b', 'type': 'person',
                                                                             'name': 'Annie'}])]))
        ids = {e['name']: e['id'] for e in self.json_of('entities', '--store', self.store, '--type', 'person')}
        code, _, _ = self.run_cli('merge', '--store', self.store, str(ids['Ann']), str(2 ** 63))
        self.assertNotEqual(code, 0)
        self.assertEqual([f for f in os.listdir(self.dir) if '.before-merge-' in f], [])   # no backup for a bad id
        code, _, _ = self.run_cli('entity', '--store', self.store, str(2 ** 63))
        self.assertNotEqual(code, 0)
        code, out, err = self.run_cli('merge', '--store', self.store, str(ids['Ann']), str(ids['Annie']))
        self.assertEqual(code, 0, err)
        backups = [f for f in os.listdir(self.dir) if '.before-merge-' in f]
        self.assertEqual(len(backups), 1)
        self.assertEqual(os.stat(os.path.join(self.dir, backups[0])).st_mode & 0o777, 0o600)
        self.assertEqual(self.json_of('entity', '--store', self.store, 'Annie')['id'], ids['Ann'])

    def test_store_in_git_work_tree_refused(self):
        inside = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'x.sqlite')
        code, _, err = self.run_cli('init', '--store', inside)
        self.assertNotEqual(code, 0)
        self.assertIn('git work tree', err)
        self.assertFalse(os.path.exists(inside))


if __name__ == '__main__':
    unittest.main()
