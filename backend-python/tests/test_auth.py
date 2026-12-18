"""Regression tests for the optional self-hosted backend.  Run from backend-python/:  pytest -q"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402

client = TestClient(main.app)


def test_health():
    r = client.get("/")
    assert r.status_code == 200 and r.json()["status"] == "ONLINE"


def test_cannot_self_register_as_admin():
    r = client.post("/api/auth/register",
                    json={"name": "Evil", "email": "evil@example.com", "password": "secret123", "role": "admin"})
    assert r.status_code == 422


def test_register_then_login():
    body = {"name": "Saloni", "email": "farmer@example.com", "password": "secret123"}
    assert client.post("/api/auth/register", json=body).status_code == 200
    r = client.post("/api/auth/login", json={"email": body["email"], "password": body["password"]})
    assert r.status_code == 200 and r.json()["user"]["role"] == "farmer"


def test_farmer_cannot_read_admin_stats():
    body = {"name": "Ravi", "email": "ravi@example.com", "password": "secret123"}
    token = client.post("/api/auth/register", json=body).json()["access_token"]
    r = client.get("/api/admin/stats", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 403


def test_jwt_secret_is_never_the_old_public_default():
    assert main.SECRET_KEY != "krishikonnect-dev-secret-change-in-prod"
