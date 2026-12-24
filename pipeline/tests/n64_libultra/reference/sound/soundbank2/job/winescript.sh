echo 'wine /fw64/sgi2pc/tool/tabledesign.exe "job/misc_sound.aiff" > "job/misc_sound.table"'
wine /fw64/sgi2pc/tool/tabledesign.exe "job/misc_sound.aiff" > "job/misc_sound.table"
echo 'wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/misc_sound.table" "job/misc_sound.aiff" "job/misc_sound.aifc"'
wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/misc_sound.table" "job/misc_sound.aiff" "job/misc_sound.aifc"
echo 'wine /fw64/sgi2pc/tool/tabledesign.exe "job/negative.aiff" > "job/negative.table"'
wine /fw64/sgi2pc/tool/tabledesign.exe "job/negative.aiff" > "job/negative.table"
echo 'wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/negative.table" "job/negative.aiff" "job/negative.aifc"'
wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/negative.table" "job/negative.aiff" "job/negative.aifc"
echo 'wine /fw64/sgi2pc/tool/tabledesign.exe "job/negative_2.aiff" > "job/negative_2.table"'
wine /fw64/sgi2pc/tool/tabledesign.exe "job/negative_2.aiff" > "job/negative_2.table"
echo 'wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/negative_2.table" "job/negative_2.aiff" "job/negative_2.aifc"'
wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/negative_2.table" "job/negative_2.aiff" "job/negative_2.aifc"
echo 'wine /fw64/sgi2pc/tool/tabledesign.exe "job/save.aiff" > "job/save.table"'
wine /fw64/sgi2pc/tool/tabledesign.exe "job/save.aiff" > "job/save.table"
echo 'wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/save.table" "job/save.aiff" "job/save.aifc"'
wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/save.table" "job/save.aiff" "job/save.aifc"
echo 'wine /fw64/sgi2pc/tool/tabledesign.exe "job/sharp_echo.aiff" > "job/sharp_echo.table"'
wine /fw64/sgi2pc/tool/tabledesign.exe "job/sharp_echo.aiff" > "job/sharp_echo.table"
echo 'wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/sharp_echo.table" "job/sharp_echo.aiff" "job/sharp_echo.aifc"'
wine /fw64/sgi2pc/tool/ADPCMENC.EXE -c "job/sharp_echo.table" "job/sharp_echo.aiff" "job/sharp_echo.aifc"
