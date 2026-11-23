from fastapi.testclient import TestClient
from backend.main import app, calculate_divider

client = TestClient(app)

def test_health():
    assert client.get('/health').json()['status'] == 'ok'

def test_divider():
    assert calculate_divider(5, 1000, 1000) == 2.5
    assert client.post('/tools/voltage-divider', json={'vin':5,'r1':1000,'r2':1000}).json()['vout'] == 2.5

def test_invalid():
    assert client.post('/tools/voltage-divider', json={'vin':5,'r1':0,'r2':1000}).status_code == 422

def test_mcp_server_imports():
    # Guards against MCP SDK API breaks (e.g. v2 FastMCP -> MCPServer rename).
    from backend import mcp_server
    assert mcp_server.voltage_divider(5, 1000, 1000)["vout_volts"] == 2.5
