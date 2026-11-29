import contextlib
import fcntl
import hashlib
import io
import builtins
import json
import math
import os
import stat
import subprocess
import tempfile
import unittest
from unittest import mock

import embed_texts as et
import export_page_vectors as epv
import tei
import vectors

SECRET = 'zzsecretzz'
DIM = 4


def vec(text):
    h = hashlib.sha256(text.encode()).digest()
    v = [(h[i] + 1) / 256.0 for i in range(DIM)]
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


def unit(*xs):
    n = math.sqrt(sum(x * x for x in xs))
    return [x / n for x in xs]


def done(cmd, out='', code=0):
    return subprocess.CompletedProcess(cmd, code, stdout=out, stderr='')


class FakeTei:
    """Stands in for subprocess.run: answers /info and /embed, records what was sent."""

    def __init__(self, max_batch=32, interrupt_at=None, models=('test-model',), bad_batches=()):
        self.sent = []
        self.max_batch = max_batch
        self.interrupt_at = interrupt_at
        self.models = list(models)  # model_id of each /info answer; the last one repeats
        self.infos = 0
        self.bad_batches = bad_batches  # 1-based distinct batches answered with a non-unit vector

    def __call__(self, cmd, **kw):
        assert isinstance(cmd, list) and not kw.get('shell')
        if cmd[-1].endswith('/info'):
            model = self.models[min(self.infos, len(self.models) - 1)]
            self.infos += 1
            return done(cmd, json.dumps({'model_id': model, 'max_client_batch_size': self.max_batch}))
        inputs = json.loads(kw['input'])['inputs']
        self.sent.append(inputs)
        if self.interrupt_at == len(self.sent):
            raise KeyboardInterrupt
        rows = [vec(t) for t in inputs]
        if len({json.dumps(b) for b in self.sent}) in self.bad_batches:
            rows[-1] = [2 * x for x in rows[-1]]
        return done(cmd, json.dumps(rows))


class Tei(unittest.TestCase):
    def run_with(self, results, **kw):
        calls = []

        def fake(cmd, **k):
            calls.append((cmd, k))
            return results[min(len(calls), len(results)) - 1]
        with mock.patch('subprocess.run', fake):
            return calls, tei.embed_batch(['a', SECRET], **kw)

    def ok(self, n=2):
        return done([], json.dumps([[0.6, 0.8]] * n))

    def test_success_and_no_shell(self):
        calls, out = self.run_with([self.ok()])
        self.assertEqual(out, [[0.6, 0.8], [0.6, 0.8]])
        cmd, kw = calls[0]
        self.assertIsInstance(cmd, list)
        self.assertFalse(kw.get('shell'))
        self.assertEqual(json.loads(kw['input']), {'inputs': ['a', SECRET], 'truncate': True, 'normalize': True})

    def test_empty_makes_no_call(self):
        with mock.patch('subprocess.run') as m:
            self.assertEqual(tei.embed_batch([]), [])
        m.assert_not_called()

    def test_invalid_responses_raise(self):
        bad = [json.dumps([[1.0, 2.0]]),                         # count mismatch
               json.dumps([[1.0, 2.0], [1.0]]),                  # ragged
               '[[1.0, NaN], [1.0, 2.0]]',                       # non-finite
               'not json']
        for body in bad:
            with self.assertRaises(RuntimeError):
                self.run_with([done([], body)], sleep=lambda s: None, retries=1)

    def test_float32_overflow_is_invalid_and_retried(self):
        for bad in ('[[1e300, 1.0], [1.0, 1.0]]', '[[1.0, 1' + '0' * 400 + '], [1.0, 1.0]]'):
            sleeps = []
            calls, out = self.run_with([done([], bad), self.ok()], sleep=sleeps.append)
            self.assertEqual((len(calls), sleeps, len(out)), (2, [2], 2))

    def test_non_unit_vector_is_invalid_and_retried(self):
        bad = done([], json.dumps([[0.6, 0.8], [0.6, 0.9]]))
        sleeps = []
        calls, out = self.run_with([bad, self.ok()], sleep=sleeps.append)
        self.assertEqual((len(calls), sleeps, out), (2, [2], [[0.6, 0.8]] * 2))
        with self.assertRaises(RuntimeError):
            self.run_with([bad], sleep=lambda s: None)
        tol = vectors.NORM_TOLERANCE
        within = done([], json.dumps([[0.6, 0.8 * (1 + tol / 2)], [1.0, 0.0]]))
        self.assertEqual(len(self.run_with([within])[0]), 1)
        outside = done([], json.dumps([[0.0, 1 + 2 * tol], [1.0, 0.0]]))
        with self.assertRaises(RuntimeError):
            self.run_with([outside], sleep=lambda s: None)

    def test_retry_then_success(self):
        sleeps = []
        calls, out = self.run_with([done([], SECRET, 22), self.ok()], sleep=sleeps.append)
        self.assertEqual(len(calls), 2)
        self.assertEqual(sleeps, [2])
        self.assertEqual(len(out), 2)

    def test_retries_exhausted_message_has_no_text(self):
        sleeps = []
        with self.assertRaises(RuntimeError) as cm:
            self.run_with([done([], SECRET, 22)], sleep=sleeps.append)
        self.assertEqual(sleeps, [2, 4, 8])
        self.assertIn('4 attempts', str(cm.exception))
        self.assertIn('22', str(cm.exception))
        self.assertNotIn(SECRET, str(cm.exception))


class Store(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.prefix = os.path.join(self.tmp.name, 's')

    def drop_digest(self):
        with open(self.prefix + '.json') as f:
            meta = json.load(f)
        del meta['data_sha256']
        with open(self.prefix + '.json', 'w') as f:
            json.dump(meta, f)

    def write_raw(self, values, dim, digest=True):
        """A store whose .f32 holds these raw float32 values, with a matching data_sha256 when digest."""
        data = vectors.array.array('f', values)
        raw = vectors.to_le_bytes(data)
        count = len(values) // dim
        vectors.write_atomic(self.prefix + '.f32', raw)
        vectors.write_meta(self.prefix, vectors.make_meta(
            ['r%d' % i for i in range(count)], dim, 'm', 's', None,
            hashlib.sha256(raw).hexdigest() if digest else None))

    def test_round_trip(self):
        rows = [[0.1, -0.7, 0.5 ** 0.5], [1e-3, 0.6, 0.8]]
        vectors.write_store(self.prefix, ['a', 'b'], rows, 'm', 'sha', {'k': 1})
        meta, data = vectors.load_store(self.prefix)
        self.assertEqual((meta['count'], meta['dim'], meta['ids'], meta['extra']), (2, 3, ['a', 'b'], {'k': 1}))
        for i, r in enumerate(rows):
            for x, y in zip(vectors.row(data, 3, i), r):
                self.assertAlmostEqual(x, y, places=6)
        for ext in ('.f32', '.json'):
            self.assertEqual(stat.S_IMODE(os.stat(self.prefix + ext).st_mode), 0o600)
        with open(self.prefix + '.f32', 'rb') as f:
            self.assertEqual(f.read(4), b'\xcd\xcc\xcc=')  # 0.1f little-endian

    def test_meta_records_data_sha256(self):
        vectors.write_store(self.prefix, ['a'], [[0.6, 0.8]], 'm', 's')
        with open(self.prefix + '.json') as f:
            self.assertEqual(json.load(f)['data_sha256'], vectors.sha256_file(self.prefix + '.f32'))

    def test_unsealed_or_mismatched_store_is_rejected(self):
        vectors.write_store(self.prefix, ['a'], [[0.6, 0.8]], 'm', 's')
        with open(self.prefix + '.json') as f:
            meta = json.load(f)
        del meta['data_sha256']
        with open(self.prefix + '.json', 'w') as f:
            json.dump(meta, f)
        with self.assertRaises(ValueError) as cm:
            vectors.load_store(self.prefix)
        self.assertIn('vectors.py seal', str(cm.exception))
        vectors.write_store(self.prefix, ['a'], [[0.6, 0.8]], 'm', 's')
        with open(self.prefix + '.f32', 'wb') as f:  # same size, other bytes
            f.write(vectors.to_le_bytes(vectors.pack([[0.8, 0.6]])))
        with self.assertRaises(ValueError) as cm:
            vectors.load_store(self.prefix)
        self.assertIn('inconsistent', str(cm.exception))

    def test_seal_cli(self):
        vectors.write_store(self.prefix, ['a', 'b'], [[0.6, 0.8], [0.8, 0.6]], 'm', 's')
        with open(self.prefix + '.json') as f:
            meta = json.load(f)
        del meta['data_sha256']
        with open(self.prefix + '.json', 'w') as f:
            json.dump(meta, f)
        with contextlib.redirect_stdout(io.StringIO()):
            vectors.main(['vectors.py', 'seal', self.prefix])
        loaded, _ = vectors.load_store(self.prefix)
        self.assertEqual(loaded['ids'], ['a', 'b'])
        self.assertEqual(stat.S_IMODE(os.stat(self.prefix + '.json').st_mode), 0o600)
        self.drop_digest()
        with open(self.prefix + '.f32', 'ab') as f:
            f.write(b'\0')
        with self.assertRaises(SystemExit) as cm:
            vectors.main(['vectors.py', 'seal', self.prefix])
        self.assertIn('size', str(cm.exception))
        with self.assertRaises(SystemExit):
            vectors.main(['vectors.py', 'bogus', self.prefix])

    def test_seal_refuses_a_store_that_has_a_digest(self):
        vectors.write_store(self.prefix, ['a'], [[0.6, 0.8]], 'm', 's')
        with open(self.prefix + '.f32', 'wb') as f:  # same size, other bytes: a mismatched store
            f.write(vectors.to_le_bytes(vectors.pack([[0.8, 0.6]])))
        with self.assertRaises(SystemExit) as cm:
            vectors.main(['vectors.py', 'seal', self.prefix])
        self.assertIn('legacy', str(cm.exception))
        with self.assertRaises(ValueError):
            vectors.load_store(self.prefix)

    def test_seal_refuses_non_finite_values(self):
        for bad in (float('nan'), float('inf')):
            self.write_raw([0.6, bad], 2, digest=False)
            with self.assertRaises(SystemExit) as cm:
                vectors.main(['vectors.py', 'seal', self.prefix])
            self.assertIn('non-finite', str(cm.exception))
            with open(self.prefix + '.json') as f:
                self.assertNotIn('data_sha256', json.load(f))

    def test_mismatch_says_rebuild_and_only_a_missing_digest_suggests_seal(self):
        vectors.write_store(self.prefix, ['a'], [[0.6, 0.8]], 'm', 's')
        with open(self.prefix + '.f32', 'wb') as f:
            f.write(vectors.to_le_bytes(vectors.pack([[0.8, 0.6]])))
        with self.assertRaises(ValueError) as cm:
            vectors.load_store(self.prefix)
        self.assertIn('rebuild', str(cm.exception))
        self.assertNotIn('seal', str(cm.exception))
        self.drop_digest()
        with self.assertRaises(ValueError) as cm:
            vectors.load_store(self.prefix)
        self.assertIn('vectors.py seal', str(cm.exception))

    def test_load_rejects_non_finite_values(self):
        for bad in (float('nan'), float('inf'), float('-inf')):
            self.write_raw([0.6, 0.8, 1.0, bad, 0.0, 1.0], 2)
            with self.assertRaises(ValueError) as cm:
                vectors.load_store(self.prefix)
            self.assertIn('non-finite', str(cm.exception))

    def test_load_checks_the_norm_of_every_row(self):
        rows = [[0.6, 0.8]] * 7
        vectors.write_store(self.prefix, ['r%d' % i for i in range(7)], rows, 'm', 's')
        with open(self.prefix + '.f32', 'rb') as f:
            raw = bytearray(f.read())
        raw[2 * 8:2 * 8 + 8] = vectors.to_le_bytes(vectors.array.array('f', [3.0, 4.0]))  # row 2, not sampled before
        with open(self.prefix + '.f32', 'wb') as f:
            f.write(raw)
        with open(self.prefix + '.json') as f:
            meta = json.load(f)
        meta['data_sha256'] = vectors.sha256_file(self.prefix + '.f32')
        with open(self.prefix + '.json', 'w') as f:
            json.dump(meta, f)
        with self.assertRaises(ValueError) as cm:
            vectors.load_store(self.prefix)
        self.assertIn('row 2', str(cm.exception))

    def test_load_rejects_rows_that_are_not_unit_length(self):
        rows = [[0.6, 0.8], [1.0, 0.0], [0.0, 1.0]]
        for i, bad in ((0, [0.6, 0.9]), (1, [2.0, 0.0]), (2, [0.0, 0.99])):
            values = [x for r in rows[:i] + [bad] + rows[i + 1:] for x in r]
            self.write_raw(values, 2)
            with self.assertRaises(ValueError) as cm:
                vectors.load_store(self.prefix)
            self.assertIn('row %d' % i, str(cm.exception))
        self.write_raw([0.6, 0.8, 1.0, 0.0, 0.0, 1.0005], 2)  # within 1e-3
        self.assertEqual(vectors.load_store(self.prefix)[0]['count'], 3)

    def test_symlinked_store_file_is_refused(self):
        target = os.path.join(self.tmp.name, 'target.json')
        with open(target, 'w') as f:
            f.write('keep')
        os.symlink(target, self.prefix + '.json')
        with self.assertRaises(SystemExit) as cm:
            vectors.write_store(self.prefix, ['a'], [[0.6, 0.8]], 'm', 's')
        self.assertIn('symbolic link', str(cm.exception))
        self.assertFalse(os.path.exists(self.prefix + '.f32'))
        self.assertTrue(os.path.islink(self.prefix + '.json'))
        with open(target) as f:
            self.assertEqual(f.read(), 'keep')

    def test_non_finite_float32_rejected(self):
        for bad in (1e300, 10 ** 400, float('inf'), float('nan'), True):
            with self.assertRaises(ValueError):
                vectors.pack([[1.0, bad]])
        with self.assertRaises(ValueError):
            vectors.write_store(self.prefix, ['a'], [[1.0, 1e300]], 'm', 's')
        self.assertFalse(os.path.exists(self.prefix + '.f32'))

    def test_size_mismatch(self):
        vectors.write_store(self.prefix, ['a'], [[1.0, 2.0]], 'm', 's')
        with open(self.prefix + '.f32', 'ab') as f:
            f.write(b'\0')
        with self.assertRaises(ValueError):
            vectors.load_store(self.prefix)

    def test_ids_count_mismatch(self):
        vectors.write_store(self.prefix, ['a'], [[1.0, 2.0]], 'm', 's')
        with open(self.prefix + '.json') as f:
            meta = json.load(f)
        meta['ids'] = ['a', 'b']
        with open(self.prefix + '.json', 'w') as f:
            json.dump(meta, f)
        with self.assertRaises(ValueError):
            vectors.load_store(self.prefix)

    def test_refuses_git_worktree(self):
        os.mkdir(os.path.join(self.tmp.name, '.git'))
        with self.assertRaises(SystemExit):
            vectors.write_store(self.prefix, ['a'], [[1.0]], 'm', 's')
        self.assertFalse(os.path.exists(self.prefix + '.f32'))

    def test_sha256_file(self):
        p = os.path.join(self.tmp.name, 'x')
        with open(p, 'wb') as f:
            f.write(b'abc')
        self.assertEqual(vectors.sha256_file(p), hashlib.sha256(b'abc').hexdigest())


class Embed(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.input = os.path.join(self.tmp.name, 'in.jsonl')
        self.out = os.path.join(self.tmp.name, 'out')

    def passages(self, n=5, path=None, tag=''):
        with open(path or self.input, 'w') as f:
            for i in range(n):
                f.write(json.dumps({'page_id': 'p%d' % (i // 2), 'i': i % 2, 'start': 0, 'end': 1,
                                    'text': '%s text %d %s' % (SECRET, i, tag)}) + '\n')

    def go(self, fake, *extra, kind='passages', out=None):
        argv = ['--kind', kind, '--input', self.input, '--out', out or self.out] + list(extra)
        buf, err = io.StringIO(), io.StringIO()
        with mock.patch('subprocess.run', fake), contextlib.redirect_stdout(buf), contextlib.redirect_stderr(err):
            try:
                et.main(argv)
            finally:
                self.output = buf.getvalue() + err.getvalue()
        self.assertNotIn(SECRET, self.output)
        return buf.getvalue()

    def test_passages_ids_and_prefix(self):
        self.passages(3)
        fake = FakeTei()
        out = self.go(fake, '--prefix', 'PFX: ')
        self.assertIn('rows: 3', out)
        self.assertIn('dim: %d' % DIM, out)
        self.assertIn('model_id: test-model', out)
        self.assertIn('seconds:', out)
        self.assertTrue(all(t.startswith('PFX: ') for b in fake.sent for t in b))
        meta, data = vectors.load_store(self.out)
        self.assertEqual(meta['ids'], ['p0#0', 'p0#1', 'p1#0'])
        self.assertEqual(meta['extra'], {'prefix': 'PFX: ', 'kind': 'passages'})
        self.assertEqual(list(vectors.row(data, DIM, 0)),
                         list(vectors.pack([vec('PFX: %s text 0 ' % SECRET)])))
        self.assertFalse(os.path.exists(self.out + '.f32.part'))
        self.assertFalse(os.path.exists(self.out + '.part.json'))

    def test_store_is_sealed_with_data_sha256(self):
        self.passages(3)
        self.go(FakeTei())
        meta, _ = vectors.load_store(self.out)
        self.assertEqual(meta['data_sha256'], vectors.sha256_file(self.out + '.f32'))

    def test_crash_between_publishing_data_and_meta_is_detected(self):
        self.passages(3)
        self.go(FakeTei())
        self.passages(3, tag='changed')  # same shape, new vectors
        real = os.replace

        def crash_on_data(src, dst):
            if dst == self.out + '.f32':
                raise RuntimeError('crash')
            return real(src, dst)
        with mock.patch.object(et.os, 'replace', crash_on_data):
            with self.assertRaises(SystemExit):
                self.go(FakeTei())
        with self.assertRaises(ValueError):  # new meta, old vectors
            vectors.load_store(self.out)
        fake = FakeTei()
        self.go(fake)  # a rerun publishes the finished part file without embedding again
        self.assertEqual(fake.sent, [])
        meta, _ = vectors.load_store(self.out)
        self.assertEqual(meta['count'], 3)
        self.assertEqual(meta['data_sha256'], vectors.sha256_file(self.out + '.f32'))

    def test_input_is_read_once(self):
        self.passages(3)
        opened = []
        real = builtins.open

        def counting(path, *a, **kw):
            if path == self.input:
                opened.append(path)
            return real(path, *a, **kw)
        with mock.patch('builtins.open', counting):
            self.go(FakeTei())
        self.assertEqual(len(opened), 1)

    def test_input_with_unicode_separators_and_carriage_returns(self):
        rec = {'page_id': 'p', 'i': 0, 'text': 'x\u2028y\u0085z'}
        ids, texts = et.parse_passages((json.dumps(rec, ensure_ascii=False) + '\r\n').encode())
        self.assertEqual((ids, texts), (['p#0'], ['x\u2028y\u0085z']))
        two = (json.dumps(rec) + '\r' + json.dumps(rec) + '\n').encode()
        with self.assertRaises(ValueError):
            et.parse_passages(two)

    def test_symlinked_part_file_is_refused(self):
        self.passages(3)
        target = os.path.join(self.tmp.name, 'target')
        open(target, 'w').close()
        os.symlink(target, self.out + '.f32.part')
        with self.assertRaises(SystemExit) as cm:
            self.go(FakeTei())
        self.assertIn('symbolic link', str(cm.exception))
        self.assertEqual(os.path.getsize(target), 0)

    def test_every_output_path_is_guarded_against_symlinks(self):
        self.passages(3)
        target = os.path.join(self.tmp.name, 'target')
        for suffix in ('.f32', '.json', '.f32.part', '.part.json', '.lock'):
            with open(target, 'w') as f:
                f.write('keep')
            os.symlink(target, self.out + suffix)
            fake = FakeTei()
            with self.assertRaises(SystemExit) as cm:
                self.go(fake)
            self.assertIn('symbolic link', str(cm.exception))
            self.assertEqual(fake.sent, [])
            with open(target) as f:
                self.assertEqual(f.read(), 'keep')
            os.unlink(self.out + suffix)

    def test_resume_does_not_truncate_through_a_symlink(self):
        part_json = self.out + '.part.json'
        with open(part_json, 'w') as f:
            json.dump({'source_sha256': 'x', 'dim': DIM, 'model_id': 'm', 'prefix': '', 'kind': 'passages'}, f)
        target = os.path.join(self.tmp.name, 'target')
        with open(target, 'wb') as f:
            f.write(b'\0' * (DIM * 4 + 2))  # one row and a partial one
        os.symlink(target, self.out + '.f32.part')
        with self.assertRaises(ValueError) as cm:
            et.resume_rows(self.out + '.f32.part', part_json, 'x', 'm', '', 'passages', 5)
        self.assertIn('symbolic link', str(cm.exception))
        self.assertEqual(os.path.getsize(target), DIM * 4 + 2)

    def test_lock_held_by_another_run_is_refused(self):
        self.passages(3)
        fd = os.open(self.out + '.lock', os.O_WRONLY | os.O_CREAT, 0o600)
        self.addCleanup(os.close, fd)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        fake = FakeTei()
        with self.assertRaises(SystemExit) as cm:
            self.go(fake)
        self.assertIn('another embed_texts.py run', str(cm.exception))
        self.assertEqual(fake.sent, [])
        self.assertFalse(os.path.exists(self.out + '.f32.part'))
        self.assertFalse(os.path.exists(self.out + '.json'))

    def test_lock_file_mode_and_lifetime(self):
        self.passages(5)
        seen = []
        real = et.embed

        def spy(args):
            seen.append(stat.S_IMODE(os.stat(self.out + '.lock').st_mode))
            with self.assertRaises(BlockingIOError):  # held for the whole run
                fd = os.open(self.out + '.lock', os.O_WRONLY)
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                finally:
                    os.close(fd)
            return real(args)
        with mock.patch.object(et, 'embed', spy):
            with self.assertRaises(SystemExit):
                self.go(FakeTei(interrupt_at=2), '--batch', '2')
            self.assertTrue(os.path.exists(self.out + '.lock'))  # kept after a failed run
            self.go(FakeTei(), '--batch', '2')
        self.assertEqual(seen, [0o600, 0o600])
        self.assertTrue(os.path.exists(self.out + '.lock'))  # never deleted, so a lock is always on the visible file
        fd = os.open(self.out + '.lock', os.O_WRONLY)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)  # and it is free again after the run
        finally:
            os.close(fd)
        self.go(FakeTei())  # an up-to-date run works with the lock file present

    def test_non_finite_part_file_is_deleted_not_published(self):
        self.passages(5)
        with self.assertRaises(SystemExit):
            self.go(FakeTei(interrupt_at=2), '--batch', '2')
        with open(self.out + '.f32.part', 'r+b') as f:  # a finished row turns into nan
            f.write(vectors.to_le_bytes(vectors.array.array('f', [float('nan')])))
        with self.assertRaises(SystemExit) as cm:
            self.go(FakeTei(), '--batch', '2')
        self.assertIn('run again', str(cm.exception))
        for suffix in ('.f32.part', '.part.json', '.f32', '.json'):
            self.assertFalse(os.path.exists(self.out + suffix), suffix)
        fake = FakeTei()
        self.go(fake, '--batch', '2')  # the rerun embeds everything again
        self.assertEqual(sum(len(b) for b in fake.sent), 5)
        self.assertEqual(vectors.load_store(self.out)[0]['count'], 5)

    def no_sleep(self):
        real = tei.embed_batch
        return mock.patch.object(et.tei, 'embed_batch', lambda texts, **kw: real(texts, sleep=lambda s: None, **kw))

    def test_non_unit_batch_is_retried_and_never_appended(self):
        self.passages(5)
        fake = FakeTei(bad_batches=(2,))
        with self.no_sleep(), self.assertRaises(SystemExit) as cm:
            self.go(fake, '--batch', '2')
        self.assertIn('4 attempts', str(cm.exception))
        self.assertEqual(len(fake.sent), 5)  # batch 1, then batch 2 four times
        self.assertEqual(os.path.getsize(self.out + '.f32.part'), 2 * DIM * 4)  # only batch 1
        self.assertFalse(os.path.exists(self.out + '.json'))
        fake = FakeTei()
        self.go(fake, '--batch', '2')  # a rerun resumes after batch 1
        self.assertEqual(sum(len(b) for b in fake.sent), 3)
        self.assertEqual(vectors.load_store(self.out)[0]['count'], 5)

    def test_model_change_during_run_is_not_published(self):
        self.passages(5)
        fake = FakeTei(models=('test-model', 'other-model'))
        with self.assertRaises(SystemExit) as cm:
            self.go(fake, '--batch', '2')
        self.assertIn("embedding server's model changed during the run", str(cm.exception))
        self.assertEqual(fake.infos, 2)
        self.assertFalse(os.path.exists(self.out + '.f32'))
        self.assertFalse(os.path.exists(self.out + '.json'))
        self.assertEqual(os.path.getsize(self.out + '.f32.part'), 5 * DIM * 4)
        self.assertTrue(os.path.exists(self.out + '.part.json'))
        fake = FakeTei(models=('other-model',))
        self.go(fake, '--batch', '2')  # a rerun on the new model starts over
        self.assertEqual(sum(len(b) for b in fake.sent), 5)
        self.assertEqual(vectors.load_store(self.out)[0]['model_id'], 'other-model')

    def test_queries_mode_filter(self):
        with open(self.input, 'w') as f:
            json.dump({'queries': [{'id': 'q1', 'query': SECRET + ' a', 'mode': 'related'},
                                   {'id': 'q2', 'query': SECRET + ' b', 'mode': 'exact'},
                                   {'id': 'q3', 'query': SECRET + ' c', 'mode': 'related'}]}, f)
        fake = FakeTei()
        self.go(fake, kind='queries')
        self.assertEqual(sum(len(b) for b in fake.sent), 2)
        self.assertEqual(vectors.load_store(self.out)[0]['ids'], ['q1', 'q3'])
        with open(self.input, 'w') as f:
            json.dump([{'id': 'q9', 'query': SECRET, 'mode': 'related'}], f)
        self.go(FakeTei(), kind='queries')
        self.assertEqual(vectors.load_store(self.out)[0]['ids'], ['q9'])

    def test_duplicate_and_empty_rejected(self):
        self.passages(2)
        with open(self.input, 'a') as f:
            f.write(json.dumps({'page_id': 'p0', 'i': 0, 'start': 0, 'end': 1, 'text': SECRET}) + '\n')
        fake = FakeTei()
        with self.assertRaises(SystemExit) as cm:
            self.go(fake)
        self.assertIn('duplicate', str(cm.exception))
        self.assertEqual(fake.sent, [])
        with open(self.input, 'w') as f:
            f.write(json.dumps({'page_id': 'p', 'i': 0, 'start': 0, 'end': 1, 'text': '  '}) + '\n')
        with self.assertRaises(SystemExit) as cm:
            self.go(fake)
        self.assertIn('row 1', str(cm.exception))

    def test_batch_capped_by_server(self):
        self.passages(5)
        fake = FakeTei(max_batch=2)
        self.go(fake, '--batch', '32')
        self.assertEqual([len(b) for b in fake.sent], [2, 2, 1])

    def test_resume_after_interrupt(self):
        self.passages(5)
        with self.assertRaises(SystemExit) as cm:
            self.go(FakeTei(interrupt_at=2), '--batch', '2')
        self.assertEqual(cm.exception.code, 130)
        self.assertTrue(os.path.exists(self.out + '.f32.part'))
        self.assertEqual(os.path.getsize(self.out + '.f32.part'), 2 * DIM * 4)
        with open(self.out + '.f32.part', 'ab') as f:
            f.write(b'\0\0')  # partial trailing row
        fake = FakeTei()
        self.go(fake, '--batch', '2')
        self.assertEqual(sum(len(b) for b in fake.sent), 3)
        ref = os.path.join(self.tmp.name, 'ref')
        self.go(FakeTei(), '--batch', '2', out=ref)
        a, b = vectors.load_store(self.out), vectors.load_store(ref)
        self.assertEqual(a[0], b[0])
        self.assertEqual(a[1], b[1])

    def test_restart_when_input_changed(self):
        self.passages(5)
        with self.assertRaises(SystemExit):
            self.go(FakeTei(interrupt_at=2), '--batch', '2')
        self.passages(5, tag='changed')
        fake = FakeTei()
        self.go(fake, '--batch', '2')
        self.assertEqual(sum(len(b) for b in fake.sent), 5)
        self.assertEqual(vectors.load_store(self.out)[0]['count'], 5)

    def test_up_to_date_makes_no_embed_calls(self):
        self.passages(3)
        self.go(FakeTei())
        fake = FakeTei()
        out = self.go(fake)
        self.assertIn('up to date', out)
        self.assertEqual(fake.sent, [])
        fake = FakeTei()
        self.go(fake, '--prefix', 'new: ')  # prefix changed: redo
        self.assertEqual(sum(len(b) for b in fake.sent), 3)

    def test_refuses_git_worktree(self):
        self.passages(1)
        os.mkdir(os.path.join(self.tmp.name, '.git'))
        with self.assertRaises(SystemExit):
            self.go(FakeTei())


class ExportPageVectors(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.out = os.path.join(self.tmp.name, 'pv')

    def test_parse_rows(self):
        ids, rows = epv.parse_rows('a|[1,2.5,-3]\nb|[0,0,1e-2]\n')
        self.assertEqual(ids, ['a', 'b'])
        self.assertEqual(rows[0], [1.0, 2.5, -3.0])

    def test_unicode_separators_do_not_split_rows(self):
        ids, rows = epv.parse_rows('a\u2028b|[1,2]\r\nc\u0085d|[3,4]\n')
        self.assertEqual(ids, ['a\u2028b', 'c\u0085d'])

    def test_psql_failure_never_shows_stderr(self):
        res = subprocess.CompletedProcess([], 2, stdout='', stderr='secret-words')
        with mock.patch('subprocess.run', return_value=res), self.assertRaises(SystemExit) as cm:
            epv.psql('c', 'd', 'u', 'select 1')
        self.assertNotIn('secret', str(cm.exception))
        self.assertIn('12 characters', str(cm.exception))

    def test_dimension_mismatch_and_bad_values(self):
        for text in ('a|[1,2]\nb|[1,2,3]\n', 'a|[1,nan]\n', 'a|[1,x]\n', 'a [1]\n', '', 'a|[1,1e300]\n'):
            with self.assertRaises(ValueError):
                epv.parse_rows(text)

    def test_main_writes_loadable_store(self):
        def fake(cmd, **kw):
            sql = cmd[-1]
            out = 'a|[0.6,0.8,0]\nb|[0,0,1]\n' if 'description_search' in sql else 'some-model\n'
            return done(cmd, out)
        buf = io.StringIO()
        with mock.patch('subprocess.run', fake), contextlib.redirect_stdout(buf):
            epv.main(['--out', self.out])
        self.assertEqual(buf.getvalue(), 'rows: 2\ndim: 3\n')
        meta, data = vectors.load_store(self.out)
        self.assertEqual((meta['ids'], meta['model_id']), (['a', 'b'], 'some-model'))
        self.assertEqual(list(vectors.row(data, 3, 1)), [0.0, 0.0, 1.0])
        self.assertEqual(meta['source_sha256'], hashlib.sha256(b'a|[0.6,0.8,0]\nb|[0,0,1]\n').hexdigest())

    def test_main_refuses_a_symlinked_output_before_any_query(self):
        target = os.path.join(self.tmp.name, 'target')
        open(target, 'w').close()
        os.symlink(target, self.out + '.f32')
        with mock.patch('subprocess.run') as run, self.assertRaises(SystemExit) as cm:
            epv.main(['--out', self.out])
        self.assertIn('symbolic link', str(cm.exception))
        run.assert_not_called()
        self.assertEqual(os.path.getsize(target), 0)

    def test_main_dimension_mismatch(self):
        def fake(cmd, **kw):
            return done(cmd, 'a|[1,2]\nb|[1]\n' if 'description_search' in cmd[-1] else 'm')
        with mock.patch('subprocess.run', fake), self.assertRaises(SystemExit):
            epv.main(['--out', self.out])
        self.assertFalse(os.path.exists(self.out + '.f32'))


if __name__ == '__main__':
    unittest.main()
