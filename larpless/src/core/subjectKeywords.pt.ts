/**
 * Portuguese names and keywords for the built-in subject library, used when Settings → Screen language is Português.
 * Same shape and rules as subjectKeywords.es.ts: keyed by the library subject's (English) name, added before the
 * subject's English keywords (minus ENGLISH_COURSE_CODES), never in place of them.
 *
 * Covers Brazilian and European Portuguese: where the two spell or name a term differently, both are listed
 * (arquivo/ficheiro, elétrica/eletrotécnica, aprendizado/aprendizagem). OCR reads pt-BR.
 *
 * Stricter where Portuguese has everyday homographs, which would vote on any screen or on distractions: no
 * "função", "sistema", "análise", "série" (TV), "oferta"/"demanda" (shops, "sob demanda"), "avaliação" (reviews and
 * exams), "classificação"/"tabela" (league tables), "frequência" (attendance lists on every LMS), "filtro" (photo
 * filters), "tecido" (fabric shops), "romance" (the film genre), "requisitos" (game requirements), "núcleo" (cell
 * nucleus as much as kernel), "escala", "lei", "média", "modelo", "processo", "registro"/"registo". Use a two-word
 * term when the single word is ambiguous ("comprimento de onda", "tecido muscular", "consulta SQL").
 * Watch page chrome too: Languages isn't called "Idiomas"/"Línguas" (Wikipedia's language menu).
 * __tests__/core/subjectLibrary.test.ts fails on a keyword shared by subjects in different groups.
 * Accents are optional for matching (both sides are accent-folded), but write them correctly.
 *
 * Pure data: no imports. Also read by scripts/embed_bench/export_subjects.mjs.
 */

export interface SubjectWordsPt {
  /** The subject's Portuguese name; matched like a keyword. */
  name: string;
  keywords: string[];
}

export const SUBJECT_KEYWORDS_PT: Record<string, SubjectWordsPt> = {
  // Sciences
  Biology: { name: 'Biologia', keywords: ['célula', 'mitose', 'meiose', 'ADN', 'ARN', 'proteína', 'enzima', 'genética', 'evolução', 'ecologia', 'fotossíntese', 'organismo'] },
  Chemistry: { name: 'Química', keywords: ['molécula', 'reação química', 'estequiometria', 'tabela periódica', 'ligação química', 'ácido', 'química orgânica', 'titulação', 'mol', 'equilíbrio químico'] },
  Physics: { name: 'Física', keywords: ['força', 'velocidade', 'aceleração', 'quantidade de movimento', 'cinemática', 'eletromagnetismo', 'electromagnetismo', 'quântica', 'termodinâmica', 'comprimento de onda', 'óptica', 'ótica'] },
  Astronomy: { name: 'Astronomia', keywords: ['estrela', 'galáxia', 'planeta', 'cosmologia', 'órbita', 'telescópio', 'buraco negro', 'desvio para o vermelho', 'astrofísica'] },
  'Earth Science': { name: 'Ciências da Terra', keywords: ['geologia', 'tectónica de placas', 'tectônica de placas', 'rocha', 'mineral', 'clima', 'atmosfera', 'erosão', 'terremoto', 'sismo'] },
  'Environmental Science': { name: 'Ciências Ambientais', keywords: ['ecossistema', 'sustentabilidade', 'mudança climática', 'alterações climáticas', 'poluição', 'biodiversidade', 'energia renovável', 'pegada de carbono'] },
  Neuroscience: { name: 'Neurociência', keywords: ['neurônio', 'neurónio', 'sinapse', 'cérebro', 'córtex cerebral', 'neurotransmissor', 'potencial de ação', 'cognição'] },

  // Maths
  Maths: { name: 'Matemática', keywords: ['equação', 'demonstração', 'teorema', 'álgebra', 'geometria', 'trigonometria', 'lista de exercícios', 'ficha de exercícios'] },
  Calculus: { name: 'Cálculo', keywords: ['derivada', 'integral', 'limite', 'diferenciação', 'integração', 'série de potências', 'série de Taylor', 'equação diferencial', 'gradiente'] },
  'Linear Algebra': { name: 'Álgebra Linear', keywords: ['matriz', 'vetor', 'autovalor', 'autovetor', 'valor próprio', 'determinante', 'transformação linear', 'base vetorial', 'subespaço'] },
  Statistics: { name: 'Estatística', keywords: ['variância', 'desvio padrão', 'desvio-padrão', 'regressão', 'teste de hipóteses', 'valor-p', 'intervalo de confiança', 'média aritmética'] },
  Probability: { name: 'Probabilidade', keywords: ['variável aleatória', 'Bayes', 'esperança matemática', 'valor esperado', 'binomial', 'distribuição normal', 'Markov', 'combinatória'] },
  'Discrete Maths': { name: 'Matemática Discreta', keywords: ['injetiva', 'sobrejetiva', 'bijetiva', 'teoria dos conjuntos', 'lógica', 'indução', 'teoria dos grafos', 'relação binária', 'álgebra de Boole'] },

  // Computing
  Programming: { name: 'Programação', keywords: ['código-fonte', 'código fonte', 'depuração', 'compilador', 'erro de compilação', 'teste unitário', 'linguagem de programação'] },
  Algorithms: { name: 'Algoritmos', keywords: ['algoritmo', 'estrutura de dados', 'complexidade', 'ordenação', 'recursão', 'recursividade', 'programação dinâmica', 'grafo', 'árvore', 'tabela de dispersão', 'tabela hash'] },
  'Data Science': { name: 'Ciência de Dados', keywords: ['conjunto de dados', 'visualização de dados', 'limpeza de dados'] },
  'Machine Learning': { name: 'Aprendizado de Máquina', keywords: ['aprendizagem automática', 'rede neural', 'rede neuronal', 'conjunto de treino', 'conjunto de treinamento', 'função de perda', 'descida de gradiente', 'gradiente descendente', 'classificador', 'sobreajuste'] },
  'Web Development': { name: 'Desenvolvimento Web', keywords: ['servidor web', 'folha de estilos'] },
  Databases: { name: 'Banco de Dados', keywords: ['base de dados', 'consulta SQL', 'chave primária', 'chave estrangeira', 'normalização', 'transação', 'diagrama entidade-relacionamento'] },
  'Digital Logic': { name: 'Lógica Digital', keywords: ['porta lógica', 'biestável', 'tabela verdade', 'tabela-verdade', 'mapa de Karnaugh', 'multiplexador', 'circuito digital'] },
  'Computer Architecture': { name: 'Arquitetura de Computadores', keywords: ['processador', 'caminho de dados', 'linguagem assembly', 'montador', 'memória cache', 'conjunto de instruções'] },
  'Operating Systems': { name: 'Sistemas Operacionais', keywords: ['sistemas operativos', 'escalonador de processos', 'escalonamento', 'gerência de memória', 'gestão de memória', 'paginação', 'impasse', 'sistema de arquivos', 'sistema de ficheiros', 'concorrência'] },
  Cybersecurity: { name: 'Cibersegurança', keywords: ['criptografia', 'cifragem', 'encriptação', 'vulnerabilidade', 'segurança de redes', 'autenticação', 'teste de intrusão', 'teste de penetração'] },

  // Engineering
  'Electrical Engineering': { name: 'Engenharia Elétrica', keywords: ['engenharia eletrotécnica', 'circuito', 'tensão elétrica', 'corrente elétrica', 'resistência elétrica', 'capacitor', 'condensador', 'amplificador operacional', 'transístor', 'lei de Ohm'] },
  'Mechanical Engineering': { name: 'Engenharia Mecânica', keywords: ['estática', 'dinâmica de corpos rígidos', 'tensão mecânica', 'deformação', 'mecânica dos fluidos', 'momento fletor', 'ciência dos materiais'] },
  'Signals & Systems': { name: 'Sinais e Sistemas', keywords: ['transformada de Fourier', 'transformada de Laplace', 'função de transferência', 'convolução', 'resposta em frequência', 'filtro passa-baixa', 'teorema da amostragem', 'transformada z'] },

  // Humanities
  History: { name: 'História', keywords: ['revolução', 'guerra', 'império', 'século', 'fonte primária', 'historiografia'] },
  Philosophy: { name: 'Filosofia', keywords: ['ética', 'epistemologia', 'metafísica', 'Kant', 'Platão', 'Aristóteles'] },
  Literature: { name: 'Literatura', keywords: ['poema', 'poesia', 'ensaio', 'análise literária', 'Camões', 'Machado de Assis', 'leitura atenta', 'figuras de linguagem'] },
  Languages: { name: 'Línguas Estrangeiras', keywords: ['vocabulário', 'gramática', 'conjugação', 'cartões de memória', 'tradução', 'francês', 'alemão'] },
  Linguistics: { name: 'Linguística', keywords: ['fonética', 'fonologia', 'sintaxe', 'semântica', 'morfologia', 'pragmática', 'AFI'] },

  // Social sciences & business
  Economics: { name: 'Economia', keywords: ['curva de oferta', 'curva de procura', 'curva de demanda', 'elasticidade', 'PIB', 'inflação', 'mercado', 'microeconomia', 'macroeconomia', 'equilíbrio de mercado'] },
  Psychology: { name: 'Psicologia', keywords: ['conduta', 'experimento', 'personalidade', 'memória', 'percepção', 'perceção'] },
  Sociology: { name: 'Sociologia', keywords: ['sociedade', 'cultura', 'desigualdade social', 'instituição', 'teoria social', 'Durkheim', 'Weber'] },
  'Political Science': { name: 'Ciência Política', keywords: ['governo', 'democracia', 'política pública', 'eleições', 'relações internacionais', 'constituição'] },
  Law: { name: 'Direito', keywords: ['jurisprudência', 'contrato', 'responsabilidade civil', 'sentença', 'jurídico', 'tribunal', 'código civil'] },
  Accounting: { name: 'Contabilidade', keywords: ['balanço patrimonial', 'demonstração de resultados', 'débito e crédito', 'livro razão', 'fluxo de caixa', 'lançamento contábil', 'lançamento contabilístico'] },
  Finance: { name: 'Finanças', keywords: ['valor presente líquido', 'VPL', 'taxa de juros', 'taxa de juro', 'renda variável', 'carteira de investimentos', 'avaliação de empresas', 'derivativos financeiros', 'derivados financeiros'] },
  'Information Management': { name: 'Gestão da Informação', keywords: ['diagrama de classes', 'caso de uso', 'levantamento de requisitos', 'engenharia de requisitos', 'sistema de informação', 'gestão de informação'] },
  Business: { name: 'Administração de Empresas', keywords: ['gestão de empresas', 'estratégia', 'marketing', 'estudo de caso', 'análise SWOT', 'operações', 'empreendedorismo', 'plano de negócios', 'plano de negócio'] },

  // Health & medicine
  Anatomy: { name: 'Anatomia', keywords: ['músculo', 'osso', 'órgão', 'sistema nervoso', 'esqueleto', 'tecido muscular', 'tecido epitelial'] },
  Medicine: { name: 'Medicina', keywords: ['diagnóstico', 'patologia', 'clínico', 'sintoma', 'paciente', 'fisiologia', 'residência médica'] },
  Pharmacology: { name: 'Farmacologia', keywords: ['fármaco', 'dose', 'receptor', 'farmacocinética', 'efeito colateral', 'efeito secundário', 'agonista', 'antagonista'] },

  // Arts & design
  'Art History': { name: 'História da Arte', keywords: ['pintura', 'Renascimento', 'movimento artístico', 'escultura', 'museu', 'Impressionismo'] },
  'Music Theory': { name: 'Teoria Musical', keywords: ['escala musical', 'escala maior', 'acorde', 'harmonia', 'notação musical', 'contraponto', 'armadura de clave'] },
  Design: { name: 'Design Gráfico', keywords: ['tipografia', 'diagramação', 'teoria das cores', 'teoria da cor', 'protótipo', 'grelha'] },
};

/** Portuguese counterparts of screenModel.ts' TEXT_DISTRACTIONS, added to them when the screen language is Português. */
export const TEXT_DISTRACTIONS_PT = [
  'redes sociais: curtidas, gostos, seguidores, comentários, stories, reels, publicações',
  'compras online: adicionar ao carrinho, preço, finalizar compra, frete grátis, portes grátis, avaliações',
  'mensagens de chat: online, digitando, a escrever, enviada, visto, grupo',
  'vídeo de entretenimento: videoclipe, inscrever-se, subscrever, playlist, visualizações, trailer',
  'videogame: jogar, nível, pontuação, jogadores, partida',
  'streaming: assistir agora, ver agora, episódio, temporada, continuar assistindo',
];
