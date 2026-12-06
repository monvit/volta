{
  pkgs,
  version ? "unstable",
}:
let
  python = pkgs.python3;
in
python.pkgs.buildPythonApplication {
  pname = "volta-analysis";
  inherit version;
  pyproject = true;

  src = ../../sources/analysis;

  build-system = with python.pkgs; [
    hatchling
  ];

  dependencies = with python.pkgs; [
    fastapi
    numpy
    pydantic
    reportlab
    uvicorn
  ];

  nativeCheckInputs = with python.pkgs; [
    pytestCheckHook
    httpx
    pypdf
  ];

  pythonImportsCheck = [ "volta_analysis" ];

  meta = {
    description = "Volta metrics analysis sidecar and CLI";
    mainProgram = "volta-analysis";
  };
}
