"""Every API change must still reach the Android contract check and build.

Since the parallel Native Android QA split (107c5ae) the work is divided:

- API Contract runs on every ``api/**`` change: the API suite, the OpenAPI
  drift check and the Android contract drift check (``android_contract check``
  compares ``mobile/src/api/generated`` with the live API).
- Native Android QA runs when the wire contract itself changes, i.e. when the
  committed OpenAPI JSON under ``api/openapi`` or the regenerated Android
  contract under ``mobile/`` changes, and then typechecks, tests and builds
  the app against it. It no longer reruns the API suite.

A wire change that skips the export fails API Contract's drift check; once it
is exported, the changed files trigger Native Android QA. These tests pin both
halves and that the trigger paths point at the files the exporters write.
"""
from __future__ import annotations

import unittest
from pathlib import Path

from app import android_contract, openapi_contract


REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
MOBILE_WORKFLOW = REPOSITORY_ROOT / ".github" / "workflows" / "mobile-android.yml"
API_WORKFLOW = REPOSITORY_ROOT / ".github" / "workflows" / "api-contract.yml"


def _repo_relative(path: Path) -> str:
    return path.resolve().relative_to(REPOSITORY_ROOT).as_posix()


class MobileCiContractTests(unittest.TestCase):
    def test_api_contract_workflow_runs_the_android_contract_check_on_every_api_change(self) -> None:
        workflow = API_WORKFLOW.read_text(encoding="utf-8")

        # Present independently under push and pull_request.
        self.assertEqual(workflow.count('- "api/**"'), 2)
        self.assertEqual(workflow.count('- "mobile/src/api/generated/**"'), 2)
        self.assertIn('python -m app.openapi_contract check', workflow)
        self.assertIn('python -m app.android_contract check', workflow)
        self.assertIn('python -m unittest discover -s tests', workflow)

    def test_wire_contract_changes_trigger_the_android_build_workflow(self) -> None:
        workflow = MOBILE_WORKFLOW.read_text(encoding="utf-8")

        openapi_dir = _repo_relative(openapi_contract.DEFAULT_CONTRACT_PATH.parent)
        android_contract_path = _repo_relative(android_contract.DEFAULT_ANDROID_CONTRACT_PATH)
        self.assertEqual(openapi_dir, "api/openapi")
        self.assertTrue(android_contract_path.startswith("mobile/"), android_contract_path)

        # Present independently under push and pull_request.
        self.assertEqual(workflow.count(f'- "{openapi_dir}/**"'), 2)
        self.assertEqual(workflow.count('- "mobile/**"'), 2)
        self.assertIn('run: npm run check', workflow)
        self.assertIn('npx expo prebuild --platform android --clean --no-install', workflow)
        self.assertIn(':app:testReleaseUnitTest :app:assembleRelease', workflow)

    def test_android_build_workflow_leaves_the_api_suite_to_api_contract(self) -> None:
        workflow = MOBILE_WORKFLOW.read_text(encoding="utf-8")

        # A blanket api/** trigger would rebuild Android for every backend-only
        # change; the API suite and contract checks run in API Contract.
        self.assertEqual(workflow.count('- "api/**"'), 0)
        self.assertNotIn('python -m unittest discover -s tests', workflow)


if __name__ == "__main__":
    unittest.main()
