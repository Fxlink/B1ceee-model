import sys, os, time, unittest
from unittest.mock import patch
sys.path.insert(0, os.path.join(os.path.dirname(__file__)))
import tdx_bridge as bridge

CODES = [('000530', 'sz'), ('000716', 'sz')]
Q1 = {'000530': {'code': '000530', 'name': '冰山冷热', 'price': 12.91, 'changePct': -9.97}}
Q2 = {'000716': {'code': '000716', 'name': '黑芝麻', 'price': 6.09, 'changePct': -10.04}}


class QuoteResilienceTest(unittest.TestCase):
    def setUp(self):
        bridge._QUOTE_LAST_GOOD = {'ts': None, 'quotes': {}}
        bridge._QUOTE_HEALTH.update({
            'source': 'unknown', 'status': 'unknown', 'lastSuccess': None,
            'lastAttempt': None, 'lastError': None, 'fallbackFrom': None, 'latencyMs': None
        })

    def test_primary_ok(self):
        with patch.object(bridge, 'fetch_quotes', return_value=Q1), \
             patch.object(bridge, 'fetch_quotes_em', side_effect=AssertionError('backup should not run')):
            quotes, meta = bridge.fetch_quotes_resilient(CODES[:1])
        self.assertEqual(meta['source'], 'tencent')
        self.assertFalse(meta['stale'])
        self.assertIn('000530', quotes)

    def test_primary_fail_backup_ok(self):
        with patch.object(bridge, 'fetch_quotes', return_value={'error': 'tencent timeout'}), \
             patch.object(bridge, 'fetch_quotes_em', return_value=dict(Q1, **Q2)):
            quotes, meta = bridge.fetch_quotes_resilient(CODES)
        self.assertEqual(meta['source'], 'tencent+eastmoney')
        self.assertEqual(meta['fallbackFrom'], 'tencent')
        self.assertFalse(meta['stale'])
        self.assertEqual(len(quotes), 2)

    def test_partial_primary_backup_fills(self):
        with patch.object(bridge, 'fetch_quotes', return_value=Q1), \
             patch.object(bridge, 'fetch_quotes_em', return_value=Q2):
            quotes, meta = bridge.fetch_quotes_resilient(CODES)
        self.assertEqual(meta['source'], 'tencent+eastmoney')
        self.assertIsNone(meta['fallbackFrom'])
        self.assertEqual(set(quotes), {'000530', '000716'})

    def test_both_fail_with_last_good(self):
        bridge._QUOTE_LAST_GOOD = {'ts': time.time() - 300, 'quotes': dict(Q1, **Q2)}
        with patch.object(bridge, 'fetch_quotes', return_value={'error': 'tencent timeout'}), \
             patch.object(bridge, 'fetch_quotes_em', return_value={'error': 'eastmoney timeout'}):
            quotes, meta = bridge.fetch_quotes_resilient(CODES)
        self.assertEqual(meta['source'], 'cache')
        self.assertTrue(meta['stale'])
        self.assertGreaterEqual(meta['lastGoodAgeSec'], 299)
        self.assertIn('000530', quotes)
        self.assertIn('000716', quotes)

    def test_both_fail_no_cache(self):
        with patch.object(bridge, 'fetch_quotes', return_value={'error': 'tencent timeout'}), \
             patch.object(bridge, 'fetch_quotes_em', return_value={'error': 'eastmoney timeout'}):
            quotes, meta = bridge.fetch_quotes_resilient(CODES)
        self.assertIn('error', quotes)
        self.assertEqual(meta['source'], 'tencent+eastmoney')
        self.assertTrue(meta['stale'])


if __name__ == '__main__':
    unittest.main()
