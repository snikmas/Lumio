"""Public operation failures without database statements or source payloads."""


class ApplicationNotFound(LookupError):
    pass


class ApplicationStorageError(RuntimeError):
    pass


class ApplicationStorageBusy(ApplicationStorageError):
    """SQLite reported temporary competing-writer contention."""


class DraftConflict(ValueError):
    pass


class SourceNotFound(LookupError):
    pass


class SourceIntakeMismatch(ValueError):
    pass


class WorkflowConflict(ValueError):
    pass


class RecordNotFound(LookupError):
    pass
