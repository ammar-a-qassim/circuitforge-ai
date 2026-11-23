"""Minimal local stdio MCP example. Not a production MCP server."""
# mcp>=2 renamed FastMCP -> MCPServer (see requirements.txt pin).
from mcp.server.mcpserver import MCPServer
from backend.main import calculate_divider

mcp = MCPServer("CircuitForge POC")

@mcp.tool()
def voltage_divider(vin: float, r1: float, r2: float) -> dict:
    """Calculate the ideal unloaded resistive divider output in volts."""
    if not (-1000 <= vin <= 1000) or not (0 < r1 <= 1e12) or not (0 < r2 <= 1e12):
        raise ValueError("vin must be ±1000 V; resistors must be >0 and <=1e12 ohm")
    return {"vout_volts": calculate_divider(vin, r1, r2), "assumptions": "ideal unloaded divider"}

if __name__ == "__main__":
    mcp.run(transport="stdio")
