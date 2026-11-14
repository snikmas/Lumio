"""Offline process harness for durable-job acceptance tests."""

import json
import sys
import time
from pathlib import Path

from test_preparation_graph import live_runtime

from study_abroad.application.research_jobs import (
    ResearchConfiguration,
    ResearchJobs,
    policy_identity,
)


def staged_jobs(path, *, boundary=None, in_flight=False, crash_finish=False):
    from study_abroad.application.preparation_graph import PreparationGraph

    path = Path(path)

    def tasks_factory(workspace, _configuration):
        tasks = live_runtime(workspace).preparation_tasks
        if in_flight:
            client = tasks.inspection_service.backend.client
            original = client.complete

            def complete(**kwargs):
                result = original(**kwargs)
                hold(path)
                return result

            client.complete = complete
        if crash_finish:
            original_publish = tasks._publish_result

            def publish(*args, **kwargs):
                result = original_publish(*args, **kwargs)
                hold(path)
                return result

            tasks._publish_result = publish
        return tasks

    config = ResearchConfiguration(
        provider="deepseek", source_hosts=["example.edu"], policy="pending"
    )
    config.policy = policy_identity(tasks_factory(path, config), config)
    jobs = ResearchJobs(path, config, tasks_factory=tasks_factory)
    if boundary:
        original = PreparationGraph._node

        def node(self, name):
            execute = original(self, name)

            def run(state):
                result = execute(state)
                if name == boundary:
                    hold(path)
                return result

            return run

        PreparationGraph._node = node
    return jobs


def origin(path):
    rt = live_runtime(path)
    rt.route = "deepseek:deepseek-flash:high"
    rt.policy = {"mode": "live", "source_hosts": ["example.edu"], "runtime_version": 1}
    return rt, rt.create(cloud_consent=True)["session_id"]


def hold(path):
    (path / "boundary").write_text("ready")
    deadline = time.monotonic() + 20
    while not (path / "release").exists():
        if time.monotonic() > deadline:
            raise RuntimeError("Test process boundary timed out")
        time.sleep(0.02)


if __name__ == "__main__":
    workspace = Path(sys.argv[1])
    mode = sys.argv[2]
    jobs = staged_jobs(
        workspace,
        boundary="gather_sources" if mode == "gather" else None,
        in_flight=mode == "in-flight",
        crash_finish=mode == "finish",
    )
    try:
        print(json.dumps(jobs.run_once()), flush=True)
    except Exception as error:
        from study_abroad.application.preparation_workflows import PreparationWorkflowError

        if isinstance(error, PreparationWorkflowError):
            print(json.dumps({"ok": False, "error": {"code": error.code}}), flush=True)
        else:
            raise
