"""Unit test for SubHDProvider first-party browser /v1/* protocol."""

import unittest
from typing import TYPE_CHECKING
from unittest.mock import patch

if TYPE_CHECKING:
    from . import subhd, test_subhd
else:
    import test_subhd
    from subliminal_patch.providers import subhd


class FirstPartyBrowserTests(unittest.TestCase):
    def test_first_party_browser_v1_endpoints(self) -> None:
        calls: list[tuple[str, str, object]] = []
        responses = [
            {"id": "sess_subhd_1"},
            {"id": "tab_subhd_1", "tabId": "tab_subhd_1"},
            {"result": {"ready": "complete", "challenge": False, "path": "/a/sid", "prepare": True}},
            {"result": {"prepared": True}},
            {"result": {"ready": "complete", "challenge": False, "path": "/down/sid", "prepare": False}},
            {"result": {"success": True, "url": "https://dl.subhd.me/file.srt"}},
            {"closed": True},
        ]

        def fake_request(method: str, path: str, body: object = None) -> object:
            calls.append((method, path, body))
            return responses.pop(0)

        with patch.dict(
            "os.environ",
            {
                "SUBHD_BROWSER_URL": "http://browser.browser.svc.cluster.local:7490",
                "SUBHD_BROWSER_TOKEN": "tok-bazarr",
                "SUBHD_BROWSER_PROFILE": "subhd",
            },
            clear=True,
        ):
            provider = subhd.SubhdProvider()
            provider.initialize()
            with patch.object(provider, "browser_request", side_effect=fake_request), patch.object(provider, "_pace"):
                url = provider.authorize_download(test_subhd.fixture_subtitle())
        self.assertEqual(url, "https://dl.subhd.me/file.srt")
        self.assertEqual(
            [path for _, path, _ in calls],
            [
                "/v1/profiles/subhd/start",
                "/v1/tabs/open",
                "/v1/tabs/tab_subhd_1/evaluate",
                "/v1/tabs/tab_subhd_1/evaluate",
                "/v1/tabs/tab_subhd_1/evaluate",
                "/v1/tabs/tab_subhd_1/evaluate",
                "/v1/tabs/tab_subhd_1/close",
            ],
        )

    def test_session_without_identity_opens_no_tab(self) -> None:
        for response in (None, [], {}, {"id": ""}, {"id": 7}):
            provider = subhd.SubhdProvider()
            with (
                self.subTest(response=response),
                patch.object(provider, "browser_request", return_value=response) as api,
                self.assertRaisesRegex(subhd.APIThrottled, "session identity"),
            ):
                provider.authorize_download(test_subhd.fixture_subtitle())
            self.assertEqual(api.call_count, 1)

    def test_provider_requires_browser_endpoint_and_token(self) -> None:
        url = {"SUBHD_BROWSER_URL": "http://browser"}
        token = {"SUBHD_BROWSER_TOKEN": "fixture"}
        for environment in ({}, url, token):
            with (
                self.subTest(environment=sorted(environment)),
                patch.dict("os.environ", environment, clear=True),
                self.assertRaises(subhd.ConfigurationError),
            ):
                subhd.SubhdProvider().initialize()

    def test_refused_download_reports_status_and_turnstile(self) -> None:
        cases = (
            (
                {"success": False, "status": 403, "turnstileRequired": True},
                "HTTP 403, turnstileRequired=true); a person must complete the site's check",
            ),
            ({"success": False, "status": 500, "turnstileRequired": False}, "HTTP 500, turnstileRequired=false)"),
            ({"success": False, "status": 200, "msg": "private"}, "HTTP 200, turnstileRequired=false)"),
            (None, "no HTTP status, turnstileRequired=false)"),
        )
        for refusal, expected in cases:
            provider = subhd.SubhdProvider()
            replies = [
                {"id": "session"},
                {"tabId": "tab"},
                {"result": {"prepared": True}},
                {"result": refusal},
                {"closed": True},
            ]
            with (
                self.subTest(refusal=refusal),
                patch.object(provider, "browser_request", side_effect=replies) as api,
                patch.object(provider, "_wait_page"),
                patch.object(provider, "_pace"),
                self.assertRaises(subhd.APIThrottled) as error,
            ):
                provider.authorize_download(test_subhd.fixture_subtitle())
            self.assertTrue(str(error.exception).endswith(expected), str(error.exception))
            self.assertNotIn("private", str(error.exception))
            # The refusal is final: nothing is retried, and the tab is closed.
            self.assertEqual(api.call_args.args[1], "/v1/tabs/tab/close")


if __name__ == "__main__":
    unittest.main()
