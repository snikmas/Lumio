"""Public provider names and exact subscription routes, without runtime setup."""

from typing import Literal, get_args

type ProviderName = Literal[
    "fixture",
    "codex-subscription",
    "codex-subscription-sol",
    "deepseek",
    "codex-subscription-astra",
]
PROVIDER_CHOICES: tuple[str, ...] = get_args(ProviderName.__value__)

SUBSCRIPTION_MODELS = {
    "codex-subscription": "gpt-6-luna",
    "codex-subscription-sol": "gpt-6.1-sol",
    "codex-subscription-astra": "gpt-6.3-astra",
}
SUBSCRIPTION_LABELS = {
    "gpt-6-luna": "GPT-6 Luna",
    "gpt-6.1-sol": "GPT-6.1 Sol",
    "gpt-6.3-astra": "GPT-6.3 Astra",
}
REASONING_EFFORT = "high"
SUBSCRIPTION_ROUTES = {
    f"codex-subscription:{model}:{REASONING_EFFORT}": provider
    for provider, model in SUBSCRIPTION_MODELS.items()
}
