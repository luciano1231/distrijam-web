"""Suma el bloque de Distrijam a un .htaccess sin tocar lo que puso el hosting.

Uso: python unir_htaccess.py <actual> <bloque> <salida>
Si el archivo actual ya tiene el bloque, lo reemplaza. Lo corre deploy.yml.
"""
import pathlib
import re
import sys

actual, bloque, salida = map(pathlib.Path, sys.argv[1:4])
texto = actual.read_text(encoding='utf-8', errors='surrogateescape') if actual.is_file() else ''
nuevo = bloque.read_text(encoding='utf-8').strip() + '\n'

marca = re.compile(r'# BEGIN Distrijam\b.*?# END Distrijam[^\n]*\n?', re.S)
resto = marca.sub('', texto).strip('\n')
if 'BEGIN Distrijam' in resto or 'END Distrijam' in resto:
    sys.exit('El .htaccess tiene el bloque cortado: no se toca.')

salida.write_text(nuevo + ('\n' + resto + '\n' if resto else ''), encoding='utf-8', errors='surrogateescape')
print(f'.htaccess: {len(resto)} caracteres del hosting conservados')
