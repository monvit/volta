{ pkgs, self' }:
pkgs.mkShell {
  inputsFrom = [ self'.packages.volta-dashboard ];
  packages = [ pkgs.vite-plus ];
  shellHook = ''
    export SSL_CERT_FILE="${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
  '';
}
