import logging

from study_abroad.application.diagnostics import report_unexpected


def test_unexpected_diagnostics_preserve_location_without_private_exception_values(caplog):
    def broken_adapter():
        private_value = "SYNTHETIC-PRIVATE-PASSPORT"
        raise TypeError(private_value)

    with caplog.at_level(logging.ERROR):
        try:
            broken_adapter()
        except TypeError as error:
            report_unexpected("submission_adapter", error)
    assert "submission_adapter" in caplog.text
    assert "TypeError" in caplog.text
    assert "broken_adapter:" in caplog.text
    assert "SYNTHETIC-PRIVATE-PASSPORT" not in caplog.text
    assert caplog.records[0].exc_info is None
