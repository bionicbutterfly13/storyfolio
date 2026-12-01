import json
import os
import stat
import subprocess
import tempfile
import unittest
from unittest import mock

import export_pages as ep
import pages as pg


def rec(i, text='alpha beta gamma', date='2020-01-02', vis='timeline', clean=None):
    return {'id': i, 'date': date, 'visibility': vis, 'text': text,
            'clean': text if clean is None else clean}


def write_jsonl(path, rows):
    with open(path, 'w') as f:
        for r in rows:
            f.write((r if isinstance(r, str) else json.dumps(r)) + '\n')


class Load(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, 'p.jsonl')

    def test_happy_path_sorted(self):
        write_jsonl(self.path, [rec('c'), rec('a', 'one two'), rec('b')])
        got = pg.load_pages(self.path)
        self.assertEqual([p.id for p in got], ['a', 'b', 'c'])
        self.assertEqual(got[0], pg.Page('a', '2020-01-02', 'timeline', 'one two', 'one two'))

    def test_duplicate_id(self):
        write_jsonl(self.path, [rec('a'), rec('a')])
        with self.assertRaises(ValueError):
            pg.load_pages(self.path)

    def test_missing_key(self):
        r = rec('a')
        del r['date']
        write_jsonl(self.path, [r])
        with self.assertRaises(ValueError):
            pg.load_pages(self.path)

    def test_clean_required_string_may_be_empty(self):
        r = rec('a')
        del r['clean']
        write_jsonl(self.path, [r])
        with self.assertRaises(ValueError):
            pg.load_pages(self.path)
        r = rec('a')
        r['clean'] = None
        write_jsonl(self.path, [r])
        with self.assertRaises(ValueError):
            pg.load_pages(self.path)
        write_jsonl(self.path, [rec('a', 'x [illegible]', clean='')])
        self.assertEqual(pg.load_pages(self.path)[0].clean, '')

    def test_lone_carriage_return_is_not_a_line_break(self):
        with open(self.path, 'w', newline='') as f:
            f.write(json.dumps(rec('a')) + '\r' + json.dumps(rec('b')) + '\n')
        with self.assertRaises(ValueError):
            pg.load_pages(self.path)

    def test_empty_text(self):
        for bad in ('', '  \n\t ', None):
            write_jsonl(self.path, [rec('a', bad)])
            with self.assertRaises(ValueError):
                pg.load_pages(self.path)

    def test_summary_numbers(self):
        texts = ['a' * n for n in (10, 20, 30, 40, 50, 60, 70, 80, 90, 100)]
        write_jsonl(self.path, [rec('p%02d' % i, t + ' x') for i, t in enumerate(texts)])
        s = pg.summary(pg.load_pages(self.path))
        self.assertEqual(s, {'pages': 10, 'words': 20, 'median_chars': 57.0,
                             'p90_chars': 92, 'max_chars': 102})


class Guard(unittest.TestCase):
    def test_refuses_inside_git_worktree(self):
        with tempfile.TemporaryDirectory() as d:
            open(os.path.join(d, '.git'), 'w').close()
            out = os.path.join(d, 'sub', 'pages.jsonl')
            os.makedirs(os.path.dirname(out))
            with self.assertRaises(SystemExit):
                ep.write_atomic(out, ['{}'])
            self.assertFalse(os.path.exists(out))


    def test_refuses_through_symlinks(self):
        with tempfile.TemporaryDirectory() as d:
            repo = os.path.join(d, 'repo')
            os.makedirs(os.path.join(repo, '.git'))
            os.makedirs(os.path.join(d, 'safe'))
            os.makedirs(os.path.join(repo, 'sub'))
            os.symlink(os.path.join(repo, 'sub'), os.path.join(d, 'safe', 'link'))
            os.symlink(os.path.join(repo, 'new.jsonl'), os.path.join(d, 'safe', 'filelink'))
            for out in (os.path.join(d, 'safe', 'link', 'pages.jsonl'),
                        os.path.join(d, 'safe', 'link', 'newdir', 'pages.jsonl'),
                        os.path.join(d, 'safe', 'filelink')):
                self.assertTrue(ep.inside_git_worktree(out), out)
                with self.assertRaises(SystemExit):
                    ep.write_atomic(out, ['{}'])
            self.assertFalse(ep.inside_git_worktree(os.path.join(d, 'safe', 'plain.jsonl')))

    def test_refuse_unsafe_outputs_checks_each_concrete_path(self):
        with tempfile.TemporaryDirectory() as d:
            target = os.path.join(d, 'target.jsonl')
            with open(target, 'w') as f:
                f.write('keep\n')
            link = os.path.join(d, 'out.jsonl')
            os.symlink(target, link)
            ep.refuse_unsafe_outputs([os.path.join(d, 'a'), os.path.join(d, 'b')])
            with self.assertRaises(SystemExit) as cm:
                ep.refuse_unsafe_outputs([os.path.join(d, 'a'), link])
            self.assertIn('symbolic link', str(cm.exception))
            with self.assertRaises(SystemExit):
                ep.write_atomic(link, ['{}'])
            with self.assertRaises(SystemExit), mock.patch('export_pages.subprocess.run') as run:
                ep.main(['--out', link])
            run.assert_not_called()
            self.assertTrue(os.path.islink(link))
            with open(target) as f:
                self.assertEqual(f.read(), 'keep\n')


WRITE_CALLS = {('os', 'replace'), ('os', 'link'), ('os', 'rename'), ('tempfile', 'mkstemp'), ('os', 'open')}
GUARDS = {'safe_target', 'refuse_unsafe_outputs', 'refuse_store_outputs'}


def writers():
    """(module, function, guarded) for every function of the proto that writes a file: it calls one of
    WRITE_CALLS or opens a file for writing with open()."""
    import ast
    here = os.path.dirname(os.path.abspath(__file__))
    out = []
    for name in sorted(os.listdir(here)):
        if not name.endswith('.py') or name.startswith('test_'):
            continue
        with open(os.path.join(here, name), encoding='utf-8') as f:
            tree = ast.parse(f.read())
        for fn in [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]:
            calls = [c for c in ast.walk(fn) if isinstance(c, ast.Call)]
            writes = False
            for c in calls:
                f_ = c.func
                if isinstance(f_, ast.Attribute) and isinstance(f_.value, ast.Name) and (f_.value.id, f_.attr) in WRITE_CALLS:
                    writes = True
                if isinstance(f_, ast.Name) and f_.id == 'open':
                    mode = c.args[1] if len(c.args) > 1 else next((k.value for k in c.keywords if k.arg == 'mode'), None)
                    if isinstance(mode, ast.Constant) and any(x in str(mode.value) for x in 'wax+'):
                        writes = True
            if writes:
                names = {getattr(c.func, 'attr', getattr(c.func, 'id', None)) for c in calls}
                out.append((name, fn.name, bool(names & GUARDS)))
    return out


class EveryWriter(unittest.TestCase):
    def test_every_writer_of_the_proto_goes_through_the_output_guard(self):
        found = writers()
        self.assertGreater(len(found), 5)
        self.assertEqual([(m, f) for m, f, guarded in found if not guarded], [])


class PassFolders(unittest.TestCase):
    """No command writes into a pass folder (one holding a batches.json of batches.py), whatever it is told."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.pass_dir = os.path.join(self.tmp.name, 'pass')
        os.makedirs(os.path.join(self.pass_dir, 'answers'))
        with open(os.path.join(self.pass_dir, 'batches.json'), 'w') as f:
            f.write('{"version": 1}')

    def test_the_low_level_guard_refuses_what_belongs_to_a_pass(self):
        for out in (os.path.join(self.pass_dir, 'batches.json'), os.path.join(self.pass_dir, 'answers', 'A01-01.json'),
                    os.path.join(self.pass_dir, 'answers', 'sub', 'x.json'), os.path.join(self.pass_dir, 'BATCHES.JSON')):
            with self.assertRaises(SystemExit, msg=out) as cm:
                ep.write_atomic(out, ['{}'])
            self.assertIn('pass', str(cm.exception))
        ep.write_atomic(os.path.join(self.pass_dir, 'answers', 'A01-01.json'), ['{}'], own_pass=self.pass_dir)

    def test_other_outputs_in_or_below_a_pass_folder_are_allowed(self):
        for out in (os.path.join(self.pass_dir, 'entries.json'), os.path.join(self.pass_dir, 'sub', 'store.json')):
            os.makedirs(os.path.dirname(out), exist_ok=True)
            ep.write_atomic(out, ['{}'])
            self.assertTrue(os.path.exists(out))

    def test_entries_group_beside_a_page_order_kept_in_a_pass_folder(self):
        import entries
        order = os.path.join(self.pass_dir, 'page-order.jsonl')
        with open(order, 'w') as f:
            f.write(json.dumps({'id': 'p1', 'ts': '2001-01-01T10:00:00.000'}) + '\n')
        with mock.patch('sys.stdout'):
            entries.main(['group', '--order', order, '--out', os.path.join(self.pass_dir, 'entries.json')])
        self.assertTrue(os.path.exists(os.path.join(self.pass_dir, 'entries.json')))

    def test_export_entries_and_rules_commands_refuse_a_pass_folder(self):
        import entries
        import rules
        manifest = os.path.join(self.pass_dir, 'batches.json')
        with self.assertRaises(SystemExit), mock.patch('export_pages.subprocess.run') as run:
            ep.main(['--out', manifest])
        run.assert_not_called()
        with self.assertRaises(SystemExit):
            entries.main(['spans', '--order', 'o', '--pages', 'p', '--starts', 's', '--out', manifest])
        with self.assertRaises(SystemExit):
            rules.main(['build', '--rulings', 'r', '--topics', 't', '--version', 'v9', '--out', manifest, '--replace'])
        with open(manifest) as f:
            self.assertEqual(f.read(), '{"version": 1}')


class Write(unittest.TestCase):
    def test_atomic_write_and_mode(self):
        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, 'pages.jsonl')
            ep.write_atomic(out, [json.dumps(rec('a')), json.dumps(rec('b'))])
            self.assertEqual(stat.S_IMODE(os.stat(out).st_mode), 0o600)
            self.assertEqual(os.listdir(d), ['pages.jsonl'])
            self.assertEqual(len(pg.load_pages(out)), 2)
            ep.write_atomic(out, [json.dumps(rec('z'))])
            self.assertEqual([p.id for p in pg.load_pages(out)], ['z'])

    def test_a_link_then_dot_dot_writes_only_where_the_guard_looked(self):
        """repo/link points outside the repo; repo/link/../x.json is outside the repo too, and so is every temporary
        file of the write (a lexical .. would put it in the repo)."""
        with tempfile.TemporaryDirectory() as d:
            repo, data = os.path.join(d, 'repo'), os.path.join(d, 'data')
            os.makedirs(os.path.join(repo, '.git'))
            os.makedirs(os.path.join(data, 'sub'))
            os.symlink(os.path.join(data, 'sub'), os.path.join(repo, 'link'))
            out = os.path.join(repo, 'link', '..', 'answers.json')
            made = []
            real_mkstemp = ep.tempfile.mkstemp

            def spy(*a, **kw):
                made.append(os.path.realpath(kw['dir']))
                return real_mkstemp(*a, **kw)
            with mock.patch('export_pages.tempfile.mkstemp', side_effect=spy):
                ep.write_atomic(out, ['{}'])
            self.assertTrue(os.path.exists(os.path.join(data, 'answers.json')))
            self.assertEqual(made, [os.path.realpath(data)])
            self.assertEqual(sorted(os.listdir(repo)), ['.git', 'link'])

    def test_the_path_is_resolved_once_for_the_check_and_the_write(self):
        """A parent link that moves into a work tree after the check must not move the write: the path checked is
        the path written."""
        with tempfile.TemporaryDirectory() as d:
            safe, repo = os.path.join(d, 'safe'), os.path.join(d, 'repo')
            os.makedirs(safe)
            os.makedirs(os.path.join(repo, '.git'))
            out = os.path.join(d, 'link', 'out.json')
            answers = iter([os.path.join(safe, 'out.json'), os.path.join(repo, 'out.json')])
            real = os.path.realpath

            def moving(path, *a, **kw):                 # the link points elsewhere at the second look
                return next(answers) if path == out else real(path, *a, **kw)
            with mock.patch('os.path.realpath', side_effect=moving):
                ep.write_atomic(out, ['{}'])
            self.assertTrue(os.path.exists(os.path.join(safe, 'out.json')))
            self.assertEqual(sorted(os.listdir(repo)), ['.git'])

    def test_failure_leaves_no_temp_and_keeps_old(self):
        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, 'pages.jsonl')
            ep.write_atomic(out, [json.dumps(rec('a'))])
            with mock.patch('export_pages.os.replace', side_effect=OSError('boom')):
                with self.assertRaises(OSError):
                    ep.write_atomic(out, [json.dumps(rec('b'))])
            self.assertEqual(os.listdir(d), ['pages.jsonl'])
            self.assertEqual([p.id for p in pg.load_pages(out)], ['a'])


def cp(returncode=0, stdout='', stderr=''):
    return subprocess.CompletedProcess([], returncode, stdout, stderr)


class Export(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.out = os.path.join(self.tmp.name, 'pages.jsonl')

    def run_main(self, result):
        with mock.patch('export_pages.subprocess.run', return_value=result) as run:
            ep.main(['--out', self.out])
        return run

    def test_success(self):
        stdout = json.dumps(rec('a', 'one two three')) + '\n' + json.dumps(rec('b', 'four five')) + '\n'
        with mock.patch('sys.stdout') as so:
            run = self.run_main(cp(0, stdout))
        printed = ''.join(c.args[0] for c in so.write.call_args_list)
        self.assertIn('pages: 2', printed)
        self.assertIn('words: 5', printed)
        self.assertNotIn('one two', printed)
        cmd = run.call_args.args[0]
        self.assertEqual(cmd[:6], ['docker', 'exec', 'immich_postgres', 'psql', '-U', 'postgres'])
        self.assertIn('-At', cmd)
        self.assertFalse(run.call_args.kwargs.get('shell'))
        self.assertEqual(len(pg.load_pages(self.out)), 2)

    def test_psql_failure(self):
        with self.assertRaises(SystemExit) as cm:
            self.run_main(cp(1, '', 'connection refused'))
        self.assertIn('psql failed', str(cm.exception))
        self.assertFalse(os.path.exists(self.out))

    def test_psql_failure_never_shows_stderr(self):
        with self.assertRaises(SystemExit) as cm:
            self.run_main(cp(3, '', 'ERROR: secret-words-here'))
        self.assertNotIn('secret', str(cm.exception))
        self.assertIn('exit 3', str(cm.exception))
        self.assertIn('%d characters' % len('ERROR: secret-words-here'), str(cm.exception))
        with self.assertRaises(SystemExit) as cm:
            self.run_main(cp(3, '', 'é' * 5))  # 5 characters, 10 bytes
        self.assertIn('5 characters', str(cm.exception))

    def test_unicode_line_separators_inside_json_do_not_split_rows(self):
        text = 'one\u2028two\u0085three\u2029four'
        lines = [json.dumps(rec('a', text), ensure_ascii=False), json.dumps(rec('b', 'x y'), ensure_ascii=False)]
        parsed, words = ep.parse_rows('\r\n'.join(lines) + '\r\n')
        self.assertEqual([json.loads(x)['id'] for x in parsed], ['a', 'b'])
        self.assertEqual(json.loads(parsed[0])['text'], text)

    def test_zero_rows(self):
        with self.assertRaises(SystemExit) as cm:
            self.run_main(cp(0, '\n'))
        self.assertIn('zero rows', str(cm.exception))
        self.assertFalse(os.path.exists(self.out))

    def test_malformed_line(self):
        for bad in ('not json', json.dumps({'id': 'a', 'date': 'd', 'visibility': 'v', 'text': 't'})):
            stdout = json.dumps(rec('a')) + '\n' + bad + '\n'
            with self.assertRaises(SystemExit):
                self.run_main(cp(0, stdout))
            self.assertFalse(os.path.exists(self.out))


if __name__ == '__main__':
    unittest.main()
