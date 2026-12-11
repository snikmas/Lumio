"""JSON schema normalization shared by structured model responses."""

from pydantic import JsonValue

from study_abroad.domain.json_data import JsonObject


def strict_schema(schema: JsonObject) -> JsonObject:
    """Make a newly generated schema require every property, including nullable ones."""

    def strict(node: JsonValue) -> None:
        if isinstance(node, dict):
            node.pop("default", None)
            if node.get("type") == "object":
                properties = node.get("properties", {})
                if not isinstance(properties, dict):
                    raise ValueError("Object schema properties must be a mapping")
                node["required"] = list(properties)
                node["additionalProperties"] = False
            for value in node.values():
                strict(value)
        elif isinstance(node, list):
            for value in node:
                strict(value)

    strict(schema)
    return schema
