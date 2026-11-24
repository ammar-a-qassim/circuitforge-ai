"""Minimal local stdio MCP example. Not a production MCP server."""
# mcp>=2 renamed FastMCP -> MCPServer (see requirements.txt pin).
from mcp.server.mcpserver import MCPServer
from backend.breadboard import Breadboard, compare_circuit
from backend.main import calculate_divider
from backend.netlist import Circuit

mcp = MCPServer("CircuitForge POC")

@mcp.tool()
def voltage_divider(vin: float, r1: float, r2: float) -> dict:
    """Calculate the ideal unloaded resistive divider output in volts."""
    if not (-1000 <= vin <= 1000) or not (0 < r1 <= 1e12) or not (0 < r2 <= 1e12):
        raise ValueError("vin must be ±1000 V; resistors must be >0 and <=1e12 ohm")
    return {"vout_volts": calculate_divider(vin, r1, r2), "assumptions": "ideal unloaded divider"}

@mcp.tool()
def compare_breadboard(circuit: dict, breadboard: dict) -> dict:
    """Check a breadboard layout against a circuit (Circuit JSON v1). Read-only.
    Returns match/complete and issues (open, short, reversed, shorted_part, unplaced,
    hole_conflict, bad_hole, ambiguous_rail) with the schematic refs and holes involved."""
    return compare_circuit(Circuit.model_validate(circuit), Breadboard.model_validate(breadboard)).as_dict()

if __name__ == "__main__":
    mcp.run(transport="stdio")
