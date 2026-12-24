echo 'wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/bomb_omb.mid" "job/bomb_omb.mid"'
wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/bomb_omb.mid" "job/bomb_omb.mid"
echo 'wine /fw64/sgi2pc/tool/midicomp.exe "job/bomb_omb.mid" "job/bomb_omb.cmp"'
wine /fw64/sgi2pc/tool/midicomp.exe "job/bomb_omb.mid" "job/bomb_omb.cmp"
echo 'wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/courseclear.mid" "job/courseclear.mid"'
wine /fw64/sgi2pc/tool/MIDICVT.EXE -o -s "src/courseclear.mid" "job/courseclear.mid"
echo 'wine /fw64/sgi2pc/tool/midicomp.exe "job/courseclear.mid" "job/courseclear.cmp"'
wine /fw64/sgi2pc/tool/midicomp.exe "job/courseclear.mid" "job/courseclear.cmp"
