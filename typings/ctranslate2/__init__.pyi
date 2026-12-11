"""CTranslate2 4.x API used by the offline translation adapter."""

class TranslationResult:
    @property
    def hypotheses(self) -> list[list[str]]: ...

class Translator:
    def __init__(
        self,
        model_path: str,
        device: str = "cpu",
        *,
        compute_type: str = "default",
        intra_threads: int = 0,
    ) -> None: ...
    def translate_batch(
        self,
        source: list[list[str]],
        *,
        beam_size: int = 2,
        max_decoding_length: int = 256,
    ) -> list[TranslationResult]: ...
