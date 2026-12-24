echo 'wine /fw64/sgi2pc/tool/tabledesign.exe "job/teleport.aiff" > "job/teleport.table"'
wine /fw64/sgi2pc/tool/tabledesign.exe "job/teleport.aiff" > "job/teleport.table"
echo 'wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/teleport.table" "job/teleport.aiff" "job/teleport.aifc"'
wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/teleport.table" "job/teleport.aiff" "job/teleport.aifc"
