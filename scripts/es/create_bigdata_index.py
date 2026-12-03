#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Create or verify the built-in bigram index used by the T6 local benchmark."""

import argparse
import json
import sys
import urllib.error
import urllib.parse
import urllib.request

DEFAULT_URL = "http://127.0.0.1:9200"
DEFAULT_INDEX = "scenic_bigdata_v1"

INDEX_DEFINITION = {
    "settings": {
        "number_of_shards": 1,
        "number_of_replicas": 0,
        "index.refresh_interval": "1s",
        "analysis": {
            "tokenizer": {
                "scenic_bigram": {"type": "ngram", "min_gram": 2, "max_gram": 2}
            },
            "analyzer": {
                "scenic_index": {
                    "type": "custom",
                    "tokenizer": "scenic_bigram",
                    "filter": ["lowercase"],
                },
                "scenic_query": {
                    "type": "custom",
                    "tokenizer": "keyword",
                    "filter": ["lowercase"],
                },
            },
        },
    },
    "mappings": {
        "dynamic": "strict",
        "properties": {
            "kind": {"type": "keyword"},
            "title": {
                "type": "text",
                "analyzer": "scenic_index",
                "search_analyzer": "scenic_query",
            },
            "city": {"type": "keyword"},
            "province": {"type": "keyword"},
            "intro": {
                "type": "text",
                "analyzer": "scenic_index",
                "search_analyzer": "scenic_query",
            },
            "price": {"type": "scaled_float", "scaling_factor": 100},
            "tags": {"type": "keyword"},
            "status": {"type": "keyword"},
            "agency_id": {"type": "keyword"},
            "ref_id": {"type": "keyword"},
            "synced_at": {
                "type": "date",
                "format": "strict_date_optional_time||epoch_millis",
            },
        },
    },
}


def request(url: str, method: str, body: bytes | None = None) -> dict | None:
    req = urllib.request.Request(
        url,
        data=body,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            text = response.read().decode("utf-8")
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        detail = error.read().decode("utf-8", errors="replace")[:500]
        raise RuntimeError(f"Elasticsearch {method} {url} HTTP {error.code}: {detail}") from error


def verify_existing_index(base_url: str, index: str) -> None:
    encoded_index = urllib.parse.quote(index, safe="")
    mappings = request(f"{base_url}/{encoded_index}/_mapping", "GET")
    settings = request(f"{base_url}/{encoded_index}/_settings", "GET")
    if mappings is None or settings is None:
        raise RuntimeError(f"Index {index} disappeared while checking its mapping")

    properties = mappings[index]["mappings"]["properties"]
    index_settings = settings[index]["settings"]["index"]
    tokenizer = index_settings["analysis"]["tokenizer"]["scenic_bigram"]
    valid = (
        properties["title"].get("analyzer") == "scenic_index"
        and properties["intro"].get("analyzer") == "scenic_index"
        and tokenizer.get("type") == "ngram"
        and str(tokenizer.get("min_gram")) == "2"
        and str(tokenizer.get("max_gram")) == "2"
    )
    if not valid:
        raise RuntimeError(
            f"Index {index} already exists with a different mapping; refusing to replace it"
        )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Create/verify the no-plugin bigram index for the T6 benchmark"
    )
    parser.add_argument("--url", default=DEFAULT_URL, help="Elasticsearch base URL")
    parser.add_argument("--index", default=DEFAULT_INDEX, help="Target index")
    args = parser.parse_args()

    base_url = args.url.rstrip("/")
    encoded_index = urllib.parse.quote(args.index, safe="")
    existing = request(f"{base_url}/{encoded_index}", "HEAD")
    if existing is None:
        body = json.dumps(INDEX_DEFINITION).encode("utf-8")
        response = request(f"{base_url}/{encoded_index}", "PUT", body)
        if not response or not response.get("acknowledged"):
            print("Elasticsearch did not acknowledge index creation", file=sys.stderr)
            return 1
        print(f"Created benchmark index: {args.index}")
        return 0

    verify_existing_index(base_url, args.index)
    print(f"Existing benchmark index verified: {args.index}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
